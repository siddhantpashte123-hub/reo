'use strict';
/**
 * Reo Code — agent loop
 * Streams assistant text, executes tool calls, feeds results back, repeats
 * until the model answers without tools or the step budget runs out.
 */

const {
  resolveClient,
  streamChat,
  ReoError,
  pickWorkingModel,
  findVerifiedModel,
  listRemoteModels,
  normalizeModelId,
} = require('./llm');
const { toOpenAITools, execute } = require('./tools');
const { buildSystemPrompt } = require('./prompt');
const { readConfig, updateConfig, rememberModel, lastGoodModel } = require('./config');
const { getProvider } = require('./providers');

const MAX_TOOL_RESULT = 30000;

function clipResult(obj) {
  const s = JSON.stringify(obj);
  if (s.length <= MAX_TOOL_RESULT) return s;
  return s.slice(0, MAX_TOOL_RESULT) + `…[truncated ${s.length - MAX_TOOL_RESULT} chars]`;
}

function sanitizeHistory(messages) {
  // Some providers reject unknown fields — keep only what the API accepts.
  return messages.map((m) => {
    const out = { role: m.role };
    if (m.content !== undefined) out.content = m.content;
    if (m.tool_calls) out.tool_calls = m.tool_calls;
    if (m.tool_call_id) out.tool_call_id = m.tool_call_id;
    if (m.name) out.name = m.name;
    return out;
  });
}

/**
 * @param {object} opts
 * @param {Array} opts.messages       mutable conversation array (system excluded)
 * @param {string} opts.cwd
 * @param {object} opts.hooks          onAssistantDelta, onReasoning, onToolStart, onToolEnd,
 *                                     onFinal, approve, askUser, onTunnel, onTurnStart
 * @param {AbortSignal} opts.signal
 */
async function runAgent({ messages, cwd, hooks = {}, signal, client: clientOverride, maxSteps }) {
  const client = clientOverride || resolveClient();
  const cfg = readConfig();
  const tools = toOpenAITools();
  const stepBudget = maxSteps || cfg.agent.maxSteps;
  const system = { role: 'system', content: buildSystemPrompt({ cwd }) };

  let steps = 0;
  let finalText = '';
  let toolsUsed = 0;
  const usedTools = new Set();

  const ctx = {
    cwd,
    approve: async (req) => {
      if (cfg.agent.approveMode === 'auto' || cfg.agent.autoApprove) return true;
      return hooks.approve ? hooks.approve(req) : true;
    },
    askUser: async (q) => (hooks.askUser ? hooks.askUser(q) : '(no interactive channel)'),
    onTunnel: (t) => hooks.onTunnel && hooks.onTunnel(t),
  };

  while (steps < stepBudget) {
    steps++;
    if (signal?.aborted) throw new Error('aborted');

    const payload = sanitizeHistory([system, ...messages]);

    let assistantText = '';
    let toolCalls = [];
    let partialToolName = '';

    const res = await streamWithHeal({
      client,
      messages: payload,
      tools,
      signal,
      hooks,
      onRetry: (info) => hooks.onNotice && hooks.onNotice({ kind: 'rate-limit', ...info }),
      onDelta: (t) => {
        assistantText += t;
        hooks.onAssistantDelta && hooks.onAssistantDelta(t);
      },
      onReasoning: (t) => hooks.onReasoning && hooks.onReasoning(t),
      onToolCallDelta: (i, tc) => {
        if (tc.function?.name) {
          partialToolName = tc.function.name;
          hooks.onToolName && hooks.onToolName(i, tc.function.name);
        }
      },
    });

    toolCalls = res.toolCalls || [];
    // Some non-tool models inline a JSON tool call as text — ignore, just show text.
    const assistantMsg = { role: 'assistant', content: assistantText || null };
    if (toolCalls.length) assistantMsg.tool_calls = toolCalls;
    messages.push(assistantMsg);

    if (!toolCalls.length) {
      finalText = assistantText;
      hooks.onFinal && hooks.onFinal(finalText, { steps, toolsUsed });
      return { text: finalText, steps, toolsUsed, tools: [...usedTools] };
    }

    for (const call of toolCalls) {
      if (signal?.aborted) throw new Error('aborted');
      toolsUsed++;
      usedTools.add(call.function.name);
      let args = {};
      try {
        args = JSON.parse(call.function.arguments || '{}');
      } catch {
        messages.push({
          role: 'tool',
          tool_call_id: call.id,
          content: JSON.stringify({ ok: false, error: 'Your tool arguments were not valid JSON. Re-issue the call with valid JSON.' }),
        });
        continue;
      }

      hooks.onToolStart && hooks.onToolStart({ id: call.id, name: call.function.name, args });

      let result;
      if (call.function.name === 'write_file' || call.function.name === 'edit_file') {
        // auto-approved by design: writing files is the core loop
        result = await execute(call.function.name, args, ctx);
      } else if (call.function.name === 'shell') {
        result = await execute(call.function.name, args, ctx);
      } else {
        result = await execute(call.function.name, args, ctx);
      }

      hooks.onToolEnd && hooks.onToolEnd({ id: call.id, name: call.function.name, args, result });

      messages.push({
        role: 'tool',
        tool_call_id: call.id,
        content: clipResult(result),
      });
    }
  }

  hooks.onFinal && hooks.onFinal(finalText, { steps, toolsUsed, budgetExhausted: true });
  return { text: finalText, steps, toolsUsed, tools: [...usedTools], budgetExhausted: true };
}

/**
 * Stream, but if the provider says the model is gone (404), find a model that
 * really exists for this key, switch to it, and retry — then remember it.
 * A retired model id should never leave the user stuck.
 */
async function streamWithHeal(args) {
  const { client, hooks } = args;
  try {
    const out = await streamChat(args);
    if (out && out.text !== undefined) rememberModel(client.providerId, client.model);
    return out;
  } catch (err) {
    const isModelGone = err && err.status === 404 && (err.code === 'model_not_found' || /model/i.test(err.message || ''));
    if (!isModelGone || client.__healed) throw err;

    hooks.onNotice?.({
      kind: 'heal',
      message: `Model "${client.model}" is gone — finding one that works…`,
    });

    // verify candidates for real — a provider may list ids that also 404
    const found = await findVerifiedModel(client, { prefer: lastGoodModel(client.providerId), limit: 3 });
    if (!found.model) {
      hooks.onNotice?.({
        kind: 'heal-failed',
        message: 'Could not find a model that works on this key.',
        available: found.available,
        tried: found.tried,
      });
      throw err;
    }
    const pick = { model: found.model, available: found.available };
    const healed = { ...client, model: pick.model, __healed: true };
    Object.assign(client, { model: pick.model });
    updateConfig({ model: pick.model });
    rememberModel(client.providerId, pick.model);

    hooks.onNotice?.({
      kind: 'healed',
      message: `Switched to "${pick.model}" and saved it for next time.`,
      model: pick.model,
      available: pick.available,
    });

    return streamChat({ ...args, client: healed });
  }
}

module.exports = { runAgent, clipResult, sanitizeHistory, streamWithHeal };
