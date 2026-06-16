/**
 * Phase transitions — enter/exit plan mode, start execution, switch models.
 */

import type { ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent';
import type { PlanModeState } from './state.js';
import type { ThinkingLevel } from './types.js';
import {
  PLAN_TOOLS,
  EXEC_TOOLS,
  PLAN_MODEL,
  PLAN_THINKING,
  EXEC_MODEL,
  EXEC_THINKING,
} from './constants.js';
import { updateUI } from './ui.js';

function activeToolSet(pi: ExtensionAPI, requested: string[]): string[] {
  const available = new Set(pi.getAllTools().map((tool) => tool.name));
  return [...new Set(requested)].filter((name) => available.has(name));
}

export function enablePlanTools(state: PlanModeState, pi: ExtensionAPI): void {
  const current = pi.getActiveTools();
  state.previousActiveTools = current;
  // Opencode-style plan mode keeps the user's current tool surface available
  // and enforces safety at permission time, instead of hiding every tool that
  // was not explicitly listed here. Add only the plan workflow tools on top.
  pi.setActiveTools(activeToolSet(pi, [...current, ...PLAN_TOOLS]));
}

export function enableExecutionTools(state: PlanModeState, pi: ExtensionAPI): void {
  const base = state.previousActiveTools ?? pi.getActiveTools();
  pi.setActiveTools(activeToolSet(pi, [...base, ...EXEC_TOOLS]));
}

export function restorePreviousTools(state: PlanModeState, pi: ExtensionAPI): void {
  pi.setActiveTools(activeToolSet(pi, state.previousActiveTools ?? EXEC_TOOLS));
}

export async function switchModel(
  pi: ExtensionAPI,
  ctx: ExtensionContext,
  preset: { provider: string; id: string },
): Promise<boolean> {
  const model = ctx.modelRegistry.find(preset.provider, preset.id);
  if (!model) {
    ctx.ui.notify(`Model ${preset.provider}/${preset.id} not found`, 'error');
    return false;
  }
  const ok = await pi.setModel(model);
  if (!ok) {
    ctx.ui.notify(`No API key for ${preset.provider}/${preset.id}`, 'error');
    return false;
  }
  return true;
}

export async function enterPlanMode(
  state: PlanModeState,
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  state.planEnabled = true;
  state.executing = false;
  state.planDir = undefined;
  state.plan = undefined;
  state.previousThinking = pi.getThinkingLevel() as ThinkingLevel;
  state.previousModel = ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined;
  enablePlanTools(state, pi);
  await switchModel(pi, ctx, PLAN_MODEL);
  pi.setThinkingLevel(PLAN_THINKING);
  ctx.ui.notify(`Plan mode ON — ${PLAN_MODEL.provider}/${PLAN_MODEL.id}:${PLAN_THINKING}`, 'info');
  updateUI(state, ctx);
  state.persist(pi);
}

export async function exitPlanMode(
  state: PlanModeState,
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  const { previousModel, previousThinking, previousActiveTools } = state;
  state.exitPreservingPlan();
  pi.setActiveTools(activeToolSet(pi, previousActiveTools ?? EXEC_TOOLS));
  if (previousModel) {
    await switchModel(pi, ctx, previousModel);
  }
  if (previousThinking) {
    pi.setThinkingLevel(previousThinking);
  }
  ctx.ui.notify('Plan mode OFF — original model restored', 'info');
  updateUI(state, ctx);
  state.persist(pi);
}

export async function startExecution(
  state: PlanModeState,
  pi: ExtensionAPI,
  ctx: ExtensionContext,
): Promise<void> {
  state.planEnabled = false;
  state.executing = true;
  state.executionStartIdx = ctx.sessionManager.getEntries().length;
  enableExecutionTools(state, pi);
  await switchModel(pi, ctx, EXEC_MODEL);
  pi.setThinkingLevel(EXEC_THINKING);
  ctx.ui.notify(
    `Executing plan — ${EXEC_MODEL.provider}/${EXEC_MODEL.id}:${EXEC_THINKING}`,
    'info',
  );
  updateUI(state, ctx);
  state.persist(pi);
}
