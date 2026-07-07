// extensions/plan-mode/index.ts
import { Key } from "@earendil-works/pi-tui";

// extensions/plan-mode/constants.ts
var PLAN_TOOLS = [
  "read",
  "bash",
  "grep",
  "find",
  "ls",
  "submit_plan",
  "submit_initiative",
  "revise_plan",
  "preview_prototype",
  "write",
  "edit",
  "questionnaire",
  "search_skills",
  "subagent",
  "plan_status",
  "set_active_plan",
  "update_plan",
  "update_initiative",
  "initiative_status",
  "reconcile_plans"
];
var EXEC_TOOLS = [
  "read",
  "bash",
  "edit",
  "write",
  "update_task",
  "update_tasks",
  "add_task",
  "plan_status",
  "set_active_plan",
  "update_plan",
  "update_initiative",
  "initiative_status",
  "reconcile_plans"
];
var PLAN_MODEL = { provider: "openai-codex", id: "gpt-5.5" };
var PLAN_THINKING = "medium";
var EXEC_MODEL = { provider: "openai-codex", id: "gpt-5.5" };
var EXEC_THINKING = "low";
var EXEC_PENDING_FILE = ".exec-pending.json";
var EXEC_MODEL_OPTIONS = [
  { label: "gpt-5.5", model: { provider: "openai-codex", id: "gpt-5.5" } },
  { label: "claude-opus-4-6", model: { provider: "anthropic", id: "claude-opus-4-6" } }
];

// extensions/plan-mode/state.ts
class PlanModeState {
  planEnabled = false;
  executing = false;
  planDir;
  plan;
  executionStartIdx;
  previousThinking;
  previousModel;
  previousActiveTools;
  persist(pi) {
    pi.appendEntry("plan-mode", {
      planEnabled: this.planEnabled,
      executing: this.executing,
      planDir: this.planDir,
      plan: this.plan,
      executionStartIdx: this.executionStartIdx
    });
  }
  restore(entries) {
    const saved = entries.filter((e) => e.type === "custom" && e.customType === "plan-mode").pop();
    if (saved?.data) {
      this.planEnabled = saved.data.planEnabled ?? this.planEnabled;
      this.executing = saved.data.executing ?? this.executing;
      this.planDir = saved.data.planDir ?? this.planDir;
      this.plan = saved.data.plan ?? this.plan;
      this.executionStartIdx = saved.data.executionStartIdx ?? this.executionStartIdx;
    }
  }
  reset() {
    this.planEnabled = false;
    this.executing = false;
    this.planDir = undefined;
    this.plan = undefined;
    this.executionStartIdx = undefined;
    this.previousActiveTools = undefined;
  }
  exitPreservingPlan() {
    this.planEnabled = false;
    this.executing = false;
    this.executionStartIdx = undefined;
    this.previousActiveTools = undefined;
  }
}

// extensions/plan-mode/index.ts
import { makePlanRuntime } from "@dreki-gg/taskman";
import { loadHandoff as loadHandoff4 } from "@dreki-gg/taskman";

// extensions/plan-mode/exec-pending.ts
import { Effect, Either, Option } from "effect";
import {
  FileSystem,
  decodeExecPendingConfig
} from "@dreki-gg/taskman";
var PLANS_DIR = ".plans";
function writeExecPending(dir, config) {
  return Effect.gen(function* () {
    const fs = yield* FileSystem;
    yield* fs.makeDir(dir);
    yield* fs.writeFileString(`${dir}/${EXEC_PENDING_FILE}`, JSON.stringify(config, null, 2) + `
`);
  });
}
function readAndClearExecPending() {
  return Effect.gen(function* () {
    const fs = yield* FileSystem;
    const maybeDirs = yield* Effect.option(fs.listDirectories(PLANS_DIR));
    if (Option.isNone(maybeDirs))
      return;
    for (const name of maybeDirs.value) {
      const dir = `${PLANS_DIR}/${name}`;
      const markerPath = `${dir}/${EXEC_PENDING_FILE}`;
      const maybeText = yield* Effect.option(fs.readFileString(markerPath));
      if (Option.isNone(maybeText))
        continue;
      let parsed;
      try {
        parsed = JSON.parse(maybeText.value);
      } catch {
        continue;
      }
      const decoded = decodeExecPendingConfig(parsed);
      if (Either.isLeft(decoded))
        continue;
      yield* Effect.ignore(fs.removeFile(markerPath));
      return { planDir: dir, config: decoded.right };
    }
    return;
  });
}

// extensions/plan-mode/index.ts
import { readTasksJsonl as readTasksJsonl5, writeTasksJsonl as writeTasksJsonl4 } from "@dreki-gg/taskman";
import { upsertPlanEntry as upsertPlanEntry4, reconcilePlanStatus as reconcilePlanStatus2 } from "@dreki-gg/taskman";

// extensions/plan-mode/ui.ts
function updateUI(state, ctx) {
  const { theme } = ctx.ui;
  if (state.executing && state.plan) {
    const done = state.plan.tasks.filter((task) => task.status === "done").length;
    const total = state.plan.tasks.length;
    ctx.ui.setStatus("plan-mode", theme.fg("accent", `\uD83D\uDCCB exec ${done}/${total}`));
  } else if (state.plan && !state.planEnabled) {
    const done = state.plan.tasks.filter((task) => task.status === "done").length;
    const total = state.plan.tasks.length;
    ctx.ui.setStatus("plan-mode", theme.fg("muted", `\uD83D\uDCCB ${done}/${total}`));
  } else if (state.planEnabled) {
    ctx.ui.setStatus("plan-mode", theme.fg("warning", "\uD83D\uDCDD plan"));
  } else {
    ctx.ui.setStatus("plan-mode", undefined);
  }
  ctx.ui.setWidget("plan-todos", undefined);
}

// extensions/plan-mode/prompts.ts
function buildPlanModePrompt() {
  return `[PLAN MODE ACTIVE]
You are in conversational plan mode — a planning dialogue with opencode-style safety: keep researching freely, but do not mutate product code.

Restrictions:
- Available tools include the user's current tool surface plus plan workflow tools: ${PLAN_TOOLS.join(", ")}
- Bash is restricted to read-only/info commands for inspection (ls, rg, grep, find, git status/log/diff/show, --help, --version, man, etc.).
- write/edit are allowed only inside .plans/ so you can maintain planning notes; product code creation/modification is blocked.
- Do NOT make product code changes during planning.

Your job is to reach shared understanding before formalizing a plan:
1. Understand the user's intent through dialogue. Push back on weak assumptions, name trade-offs, and ask clarifying questions when needed.
2. Investigate the codebase with read-only tools. Use questionnaire when explicit choices are needed.
3. Maintain a living .plans/<plan-name>/context.md as you converge — the planning-context skill covers what to capture and how.
4. Only call submit_plan after the user and agent have converged on the approach.

When you are ready to finalize the plan, call submit_plan with:
- name: a short kebab-case name (e.g. "add-auth-middleware")
- title: a human-readable plan title
- handoff: a markdown document that explains what is changing, why it matters, approach, decisions, file paths, APIs, patterns, constraints, and gotchas
- tasks: an array of tasks with id (e.g. "t-001"), description (≤60 chars), optional details, and optional depends_on task IDs

Plan weight:
- **Delegation plans** (different agent/human executes): include full details in each task so an executor with zero context can follow them. End each task's details with a **verification gate** — a concrete command and its expected output (e.g. \`bun test\` → all pass) so the executor can prove success without judgement, plus any **STOP conditions** ("if X, stop and report" instead of improvising when reality doesn't match the plan).
- **Self-execution plans** (you plan and execute in the same session): use lightweight checklist-style tasks — just id + description, skip details. The handoff doc carries the real context.

submit_plan is finalization, not the starting point. It records tasks and the handoff — it does not generate HTML.

Sizing the work — flat plan vs initiative:
- For a bounded change that fits one coherent execution session, submit a single flat plan.
- For LARGE work that does not fit one session, or spans multiple subsystems with dependencies between chunks, create an **initiative** first with submit_initiative, then submit each executable chunk as its own plan with \`initiative\` set and \`depends_on_plans\` capturing ordering. An initiative's status is a projection of its member plans; \`initiative_status\` shows which member plans are READY (all dependencies done) so the work can be split across sessions or subagents. Use \`/initiatives\` and \`update_initiative\` to track and close initiatives.

If a plan with the same name already exists and the user asks for follow-up changes (e.g. you submitted prematurely), call revise_plan instead of submit_plan. It rewrites the existing plan in place — pass only the fields that change (title, handoff, and/or tasks); status and notes are preserved for tasks whose id is unchanged.

For visual/UI/layout/style work, build a prototype with preview_prototype DURING planning, before submit_plan, so the user can react to the visual before the plan hardens. You author the HTML freely — no template engine, no imposed theme — and can delegate the markup to the ux-designer subagent for real design taste. The visual-prototype skill covers when and how.

When facing a significant technical decision with multiple viable approaches (architecture, API design, implementation strategy), use the technical-options skill: you generate the competing proposals yourself, then use the subagent tool to fan out voting agents for evaluation. Do not delegate the entire workflow to a subagent — you are the planner, you drive the process.`;
}
function buildExecutionPrompt(plan) {
  const remaining = plan.tasks.filter((task) => task.status === "pending");
  if (remaining.length === 0)
    return;
  const taskList = remaining.map((task) => {
    const line = `${task.id}. ${task.description}`;
    return task.details ? `${line}
   Details: ${task.details}` : line;
  }).join(`

`);
  const currentTask = remaining[0];
  const currentDetails = currentTask.details ? `
Details: ${currentTask.details}` : "";
  const driftCheck = plan.base_commit ? `
## Drift check (do this FIRST)
This plan was written against git commit ${plan.base_commit}. Before editing, run \`git rev-parse HEAD\`. If it differs, the codebase has moved since the plan was written: run \`git diff ${plan.base_commit} --stat\`, re-read any files the current task touches, and proceed with caution — adjust to what the code actually looks like now. This is a warning, not a stop.
` : "";
  return `[EXECUTING PLAN — FOLLOW THE PLAN EXACTLY]

You are executing a structured plan. Your ONLY job is to implement the plan tasks below, one at a time.

Rules:
- Work on ONE task at a time, starting with ${currentTask.id}
- After completing each task, IMMEDIATELY call update_task to mark it done with notes summarizing what you changed (files modified, key decisions)
- Do NOT run diagnostics, linters, test suites, or skills unless a task explicitly asks for it
- Do NOT explore the codebase beyond what the current task requires
- Do NOT deviate from the plan — if something seems wrong, call update_task with status "blocked"
- If you notice worthwhile work OUTSIDE the current plan, call add_task to capture it as a deferred follow-up, then keep going. Do NOT implement discovered work in this run — the user reviews follow-ups later via /plan resume.

## Current task
${currentTask.id}: ${currentTask.description}${currentDetails}
${driftCheck}

## Handoff
${plan.handoff}

## All remaining tasks
${taskList}

Start with ${currentTask.id} NOW. When done, call update_task(task_id="${currentTask.id}", status="done", notes="<brief summary of what you did>").`;
}

// extensions/plan-mode/context-filter.ts
function filterExecutionMessages(messages, executionStartIdx) {
  return messages.filter((_m, i) => i >= executionStartIdx);
}
function filterStalePlanMessages(messages) {
  return messages.filter((m) => {
    const msg = m;
    if (msg.customType === "plan-mode-context")
      return false;
    if (msg.role !== "user")
      return true;
    const content = msg.content;
    if (typeof content === "string") {
      return !content.includes("[PLAN MODE ACTIVE]");
    }
    if (Array.isArray(content)) {
      return !content.some((c) => c.type === "text" && c.text?.includes("[PLAN MODE ACTIVE]"));
    }
    return true;
  });
}

// extensions/plan-mode/index.ts
import { activeTasksResolved, deferredTasks, isPlanFinalizable as isPlanFinalizable2 } from "@dreki-gg/taskman";

// extensions/plan-mode/phase-transitions.ts
function activeToolSet(pi, requested) {
  const available = new Set(pi.getAllTools().map((tool) => tool.name));
  return [...new Set(requested)].filter((name) => available.has(name));
}
function enablePlanTools(state, pi) {
  const current = pi.getActiveTools();
  state.previousActiveTools = current;
  pi.setActiveTools(activeToolSet(pi, [...current, ...PLAN_TOOLS]));
}
function enableExecutionTools(state, pi) {
  const base = state.previousActiveTools ?? pi.getActiveTools();
  pi.setActiveTools(activeToolSet(pi, [...base, ...EXEC_TOOLS]));
}
function restorePreviousTools(state, pi) {
  pi.setActiveTools(activeToolSet(pi, state.previousActiveTools ?? EXEC_TOOLS));
}
async function switchModel(pi, ctx, preset) {
  const model = ctx.modelRegistry.find(preset.provider, preset.id);
  if (!model) {
    ctx.ui.notify(`Model ${preset.provider}/${preset.id} not found`, "error");
    return false;
  }
  const ok = await pi.setModel(model);
  if (!ok) {
    ctx.ui.notify(`No API key for ${preset.provider}/${preset.id}`, "error");
    return false;
  }
  return true;
}
async function enterPlanMode(state, pi, ctx) {
  state.planEnabled = true;
  state.executing = false;
  state.planDir = undefined;
  state.plan = undefined;
  state.previousThinking = pi.getThinkingLevel();
  state.previousModel = ctx.model ? { provider: ctx.model.provider, id: ctx.model.id } : undefined;
  enablePlanTools(state, pi);
  await switchModel(pi, ctx, PLAN_MODEL);
  pi.setThinkingLevel(PLAN_THINKING);
  ctx.ui.notify(`Plan mode ON — ${PLAN_MODEL.provider}/${PLAN_MODEL.id}:${PLAN_THINKING}`, "info");
  updateUI(state, ctx);
  state.persist(pi);
}
async function exitPlanMode(state, pi, ctx) {
  const { previousModel, previousThinking, previousActiveTools } = state;
  state.exitPreservingPlan();
  pi.setActiveTools(activeToolSet(pi, previousActiveTools ?? EXEC_TOOLS));
  if (previousModel) {
    await switchModel(pi, ctx, previousModel);
  }
  if (previousThinking) {
    pi.setThinkingLevel(previousThinking);
  }
  ctx.ui.notify("Plan mode OFF — original model restored", "info");
  updateUI(state, ctx);
  state.persist(pi);
}

// extensions/plan-mode/resume.ts
import { readPlansManifest } from "@dreki-gg/taskman";
import { loadHandoff } from "@dreki-gg/taskman";
import { readTasksJsonl, writeTasksJsonl } from "@dreki-gg/taskman";
import { reactivateForExecution } from "@dreki-gg/taskman";
async function pickExecutionModel(ctx) {
  const labels = EXEC_MODEL_OPTIONS.map((o) => o.label);
  const choice = await ctx.ui.select("Execute with:", labels);
  if (!choice)
    return;
  return EXEC_MODEL_OPTIONS.find((o) => o.label === choice)?.model;
}
async function executeInNewSession(ctx, runPlanIO, dir, _planData, kickoff) {
  const selectedModel = await pickExecutionModel(ctx);
  if (!selectedModel)
    return;
  await runPlanIO(writeExecPending(dir, { model: selectedModel, thinking: EXEC_THINKING }));
  const parentSession = ctx.sessionManager.getSessionFile();
  await ctx.newSession({
    parentSession,
    withSession: async (newCtx) => {
      await newCtx.sendUserMessage(kickoff);
    }
  });
}
async function resumePlan(state, pi, ctx, runPlanIO) {
  const manifest = await runPlanIO(readPlansManifest());
  const inProgress = manifest.filter((entry) => entry.status === "in-progress");
  if (inProgress.length === 0) {
    ctx.ui.notify("No in-progress plans found in .plans/plans.jsonl", "info");
    return;
  }
  const options = inProgress.map((entry) => `${entry.name} — ${entry.title}`);
  options.push("Cancel");
  const choice = await ctx.ui.select("Resume which plan?", options);
  if (!choice || choice === "Cancel")
    return;
  const planName = choice.split(" — ")[0];
  const dir = `.plans/${planName}`;
  const snapshot = await runPlanIO(readTasksJsonl(dir));
  if (!snapshot) {
    ctx.ui.notify(`Could not load ${dir}/tasks.jsonl`, "error");
    return;
  }
  state.planDir = dir;
  state.plan = {
    title: snapshot.meta.title,
    planName: snapshot.meta.plan_name,
    handoff: await runPlanIO(loadHandoff(dir)) ?? "",
    tasks: snapshot.tasks,
    base_commit: snapshot.meta.base_commit
  };
  const doneCount = state.plan.tasks.filter((task) => task.status === "done" || task.status === "skipped").length;
  const pendingCount = state.plan.tasks.filter((task) => task.status === "pending").length;
  const blockedCount = state.plan.tasks.filter((task) => task.status === "blocked").length;
  const deferredCount = state.plan.tasks.filter((task) => task.status === "deferred").length;
  if (pendingCount === 0 && blockedCount === 0 && deferredCount === 0) {
    ctx.ui.notify(`Plan "${state.plan.title}" is already complete (${doneCount}/${state.plan.tasks.length} done).`, "info");
    state.plan = undefined;
    state.planDir = undefined;
    return;
  }
  const summary = `${doneCount}/${state.plan.tasks.length} done, ${pendingCount} pending` + (blockedCount ? `, ${blockedCount} blocked` : "") + (deferredCount ? `, ${deferredCount} follow-up` : "");
  const action = await ctx.ui.select(`Resume "${state.plan.title}" (${summary}) — what next?`, [
    "Continue execution",
    "Re-plan from scratch",
    "Cancel"
  ]);
  if (!action || action === "Cancel") {
    state.plan = undefined;
    state.planDir = undefined;
    return;
  }
  if (action === "Re-plan from scratch") {
    const planTitle = state.plan.title;
    const planDirPath = state.planDir;
    await enterPlanMode(state, pi, ctx);
    pi.sendUserMessage(`There is an existing plan "${planTitle}" at ${planDirPath}/tasks.jsonl. Review it and create a revised plan using submit_plan. Keep the same plan name ("${planName}").`);
    return;
  }
  if (reactivateForExecution(state.plan.tasks, new Date().toISOString())) {
    await runPlanIO(writeTasksJsonl(dir, snapshot.meta, state.plan.tasks));
  }
  const remaining = state.plan.tasks.filter((task) => task.status === "pending");
  const taskList = remaining.map((task) => `${task.id}. ${task.description}`).join(`
`);
  const kickoff = `Resuming plan: "${state.plan.title}"

Completed: ${doneCount}/${state.plan.tasks.length} tasks

Remaining tasks:
${taskList}

Continue from ${remaining[0]?.id}. Call update_task after completing each task.`;
  await executeInNewSession(ctx, runPlanIO, dir, state.plan, kickoff);
}

// extensions/plan-mode/resolve-plan.ts
import { readPlansManifest as readPlansManifest2 } from "@dreki-gg/taskman";
import { readTasksJsonl as readTasksJsonl2 } from "@dreki-gg/taskman";
import { loadHandoff as loadHandoff2 } from "@dreki-gg/taskman";
function normalizeName(hint) {
  return hint.replace(/^\.plans\//, "").replace(/\/+$/, "").trim();
}
async function attach(state, pi, runPlanIO, name) {
  const dir = `.plans/${name}`;
  const snapshot = await runPlanIO(readTasksJsonl2(dir));
  if (!snapshot)
    return;
  const plan = {
    title: snapshot.meta.title,
    planName: snapshot.meta.plan_name,
    handoff: await runPlanIO(loadHandoff2(dir)) ?? "",
    tasks: snapshot.tasks,
    base_commit: snapshot.meta.base_commit
  };
  state.plan = plan;
  state.planDir = dir;
  state.persist(pi);
  return plan;
}
async function resolveActivePlan(state, pi, runPlanIO, opts = {}) {
  if (opts.name) {
    const hint = normalizeName(opts.name);
    if (state.plan && state.plan.planName === hint)
      return { plan: state.plan, candidates: [] };
    const manifest2 = await runPlanIO(readPlansManifest2());
    const match = manifest2.find((entry) => entry.name === hint);
    if (match) {
      const plan = await attach(state, pi, runPlanIO, match.name);
      if (plan)
        return { plan, candidates: [] };
    }
    const inProgress2 = manifest2.filter((entry) => entry.status === "in-progress");
    return { plan: undefined, candidates: inProgress2.map((entry) => entry.name) };
  }
  if (state.plan)
    return { plan: state.plan, candidates: [] };
  const manifest = await runPlanIO(readPlansManifest2());
  const inProgress = manifest.filter((entry) => entry.status === "in-progress");
  if (inProgress.length === 1) {
    const plan = await attach(state, pi, runPlanIO, inProgress[0].name);
    if (plan)
      return { plan, candidates: [] };
  }
  return { plan: undefined, candidates: inProgress.map((entry) => entry.name) };
}
async function focusActivePlan(state, pi, runPlanIO, name) {
  state.plan = undefined;
  state.planDir = undefined;
  return resolveActivePlan(state, pi, runPlanIO, { name });
}

// extensions/plan-mode/index.ts
import { reconcileInitiativeForPlan as reconcileInitiativeForPlan4 } from "@dreki-gg/taskman";
import { collectPlanDrift as collectPlanDrift2 } from "@dreki-gg/taskman";

// extensions/plan-mode/tools/submit-plan.ts
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { Effect as Effect2 } from "effect";
import { saveHandoff } from "@dreki-gg/taskman";
import { writeTasksJsonl as writeTasksJsonl2 } from "@dreki-gg/taskman";
import { upsertPlanEntry } from "@dreki-gg/taskman";
import { readInitiativesManifest } from "@dreki-gg/taskman";
import { reconcileInitiativeForPlan } from "@dreki-gg/taskman";
import { toKebabCase } from "@dreki-gg/taskman";

// extensions/plan-mode/git.ts
import { execFile } from "node:child_process";
function readHeadCommit(cwd = process.cwd()) {
  return new Promise((resolve) => {
    execFile("git", ["rev-parse", "HEAD"], { cwd }, (error, stdout) => {
      if (error)
        return resolve(undefined);
      const sha = stdout.trim();
      resolve(sha.length > 0 ? sha : undefined);
    });
  });
}

// extensions/plan-mode/tools/submit-plan.ts
function registerSubmitPlanTool(pi, runPlanIO, callbacks) {
  pi.registerTool({
    name: "submit_plan",
    label: "Submit Plan",
    description: "Finalize a conversational plan with task IDs, JSONL storage, and HANDOFF.md.",
    promptSnippet: "Finalize the plan with title, handoff, tasks, and dependencies",
    promptGuidelines: [
      "Only call submit_plan after shared understanding has been reached with the user.",
      "Each task needs an id like t-001, a short description, and optional depends_on task IDs.",
      "When a different agent or human will execute the plan, include detailed implementation instructions in each task's details field.",
      "For delegation tasks (those with details), end the details with a verification gate: a concrete command and its expected output, plus any STOP conditions, so a zero-context executor can prove success without judgement.",
      "When you are planning and executing yourself (same session), use lightweight checklist-style tasks: just id + description, omit details. Put the real context in the handoff document instead.",
      "The handoff must be thorough enough that both a human reviewer and executor agent with zero prior context can understand the plan.",
      "For visual/UI work, preview a prototype with preview_prototype during planning — before submit_plan, not as part of it.",
      "For large work split across plans, set `initiative` to the parent initiative (create it first with submit_initiative) and use `depends_on_plans` to order plans against each other — this enables ready-work tracking across sessions and agents."
    ],
    parameters: Type.Object({
      name: Type.String({
        description: 'Short kebab-case name for the plan (e.g. "add-auth-middleware")'
      }),
      title: Type.String({ description: "Human-readable plan title" }),
      handoff: Type.String({ description: "Markdown content for HANDOFF.md" }),
      tasks: Type.Array(Type.Object({
        id: Type.String({ description: "Stable task ID, e.g. t-001" }),
        description: Type.String({
          description: "Short task label for progress display (≤60 chars)"
        }),
        details: Type.Optional(Type.String({
          description: "Full implementation instructions for this task. Omit for lightweight checklist-style plans when you are executing yourself."
        })),
        depends_on: Type.Optional(Type.Array(Type.String({ description: "Dependency task ID" })))
      }), { minItems: 1 }),
      initiative: Type.Optional(Type.String({
        description: "Parent initiative name (kebab) when this plan is one chunk of a larger initiative. Create the initiative first with submit_initiative."
      })),
      depends_on_plans: Type.Optional(Type.Array(Type.String({
        description: "Names of other plans this plan depends on (cross-initiative allowed)."
      })))
    }),
    async execute(_toolCallId, params) {
      const planName = toKebabCase(params.name);
      const planDir = `.plans/${planName}`;
      const initiative = params.initiative ? toKebabCase(params.initiative) : undefined;
      const dependsOnPlans = params.depends_on_plans?.map(toKebabCase);
      const now = new Date().toISOString();
      const baseCommit = await readHeadCommit();
      const meta = {
        _type: "meta",
        title: params.title,
        plan_name: planName,
        created_at: now,
        base_commit: baseCommit
      };
      const tasks = params.tasks.map((task) => ({
        _type: "task",
        id: task.id,
        description: task.description.slice(0, 60),
        details: task.details ?? "",
        status: "pending",
        depends_on: task.depends_on,
        created_at: now,
        updated_at: now
      }));
      const plan = {
        title: params.title,
        planName,
        handoff: params.handoff,
        tasks,
        base_commit: baseCommit
      };
      const unknownInitiative = await runPlanIO(Effect2.gen(function* () {
        yield* writeTasksJsonl2(planDir, meta, tasks);
        yield* saveHandoff(planDir, params.handoff);
        yield* upsertPlanEntry(planName, {
          status: "in-progress",
          title: params.title,
          initiative,
          depends_on: dependsOnPlans
        });
        yield* reconcileInitiativeForPlan(planName);
        if (!initiative)
          return false;
        const initiatives = yield* readInitiativesManifest();
        return !initiatives.some((entry) => entry.name === initiative);
      }));
      callbacks.onPlanSubmitted(planDir, plan);
      const linkSuffix = initiative ? ` Linked to initiative "${initiative}"${unknownInitiative ? " (no initiatives.jsonl entry yet — create it with submit_initiative)" : ""}.` : "";
      return {
        content: [
          {
            type: "text",
            text: `Plan "${params.title}" saved with ${tasks.length} tasks in ${planDir}. Execute when ready.${linkSuffix}`
          }
        ],
        details: { planDir, plan, initiative, depends_on_plans: dependsOnPlans }
      };
    },
    renderCall(args, theme) {
      const name = args.name ?? "plan";
      const title = args.title ?? "";
      let content = theme.fg("toolTitle", theme.bold("submit_plan "));
      content += theme.fg("accent", name);
      if (title)
        content += " " + theme.fg("dim", `"${title}"`);
      return new Text(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const plan = result.details?.plan;
      if (!plan)
        return new Text(theme.fg("success", "✓ Plan saved"), 0, 0);
      const lines = [theme.fg("success", "✓ ") + theme.fg("accent", theme.bold(plan.title)), ""];
      for (const task of plan.tasks)
        lines.push(`  ${theme.fg("muted", task.id)} ${task.description}`);
      return new Text(lines.join(`
`), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/submit-initiative.ts
import { Text as Text2 } from "@earendil-works/pi-tui";
import { Type as Type2 } from "typebox";
import { Effect as Effect3 } from "effect";
import { saveInitiative } from "@dreki-gg/taskman";
import { upsertInitiativeEntry } from "@dreki-gg/taskman";
import { toKebabCase as toKebabCase2 } from "@dreki-gg/taskman";
function registerSubmitInitiativeTool(pi, runPlanIO) {
  pi.registerTool({
    name: "submit_initiative",
    label: "Submit Initiative",
    description: "Create an initiative that groups multiple plans for a large body of work. Submit member plans separately with their initiative set.",
    promptSnippet: "Create an initiative to group multiple plans for large work",
    promptGuidelines: [
      "Use submit_initiative when the work does not fit one coherent execution session, or spans multiple subsystems with dependencies between chunks.",
      "Create the initiative first, then submit each executable chunk as its own plan with `initiative` set and `depends_on_plans` capturing ordering.",
      "For a bounded change, skip initiatives and just submit a flat plan."
    ],
    parameters: Type2.Object({
      name: Type2.String({
        description: 'Short kebab-case name for the initiative (e.g. "auth-overhaul")'
      }),
      title: Type2.String({ description: "Human-readable initiative title" }),
      overview: Type2.String({
        description: "Markdown overview for INITIATIVE.md: the goal, the plan breakdown, ordering/dependencies, and how the chunks fit together."
      })
    }),
    async execute(_toolCallId, params) {
      const name = toKebabCase2(params.name);
      const initiativeDir = `.plans/${name}`;
      await runPlanIO(Effect3.gen(function* () {
        yield* saveInitiative(initiativeDir, params.overview);
        yield* upsertInitiativeEntry(name, { status: "in-progress", title: params.title });
      }));
      return {
        content: [
          {
            type: "text",
            text: `Initiative "${params.title}" created in ${initiativeDir}. Submit member plans with initiative: "${name}".`
          }
        ],
        details: { initiativeDir, name, title: params.title }
      };
    },
    renderCall(args, theme) {
      const name = args.name ?? "initiative";
      const title = args.title ?? "";
      let content = theme.fg("toolTitle", theme.bold("submit_initiative "));
      content += theme.fg("accent", name);
      if (title)
        content += " " + theme.fg("dim", `"${title}"`);
      return new Text2(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details?.name)
        return new Text2(theme.fg("success", "✓ Initiative created"), 0, 0);
      return new Text2(theme.fg("success", "✓ ") + theme.fg("accent", theme.bold(details.title ?? details.name)) + theme.fg("dim", ` (${details.name})`), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/revise-plan.ts
import { Text as Text3 } from "@earendil-works/pi-tui";
import { Type as Type3 } from "typebox";
import { Effect as Effect4 } from "effect";
import { saveHandoff as saveHandoff2 } from "@dreki-gg/taskman";
import { writeTasksJsonl as writeTasksJsonl3 } from "@dreki-gg/taskman";
import {
  readPlansManifest as readPlansManifest3,
  reconcilePlanStatus,
  upsertPlanEntry as upsertPlanEntry2
} from "@dreki-gg/taskman";
import { reconcileInitiativeForPlan as reconcileInitiativeForPlan2, reconcileInitiativeStatus } from "@dreki-gg/taskman";
import { isPlanFinalizable } from "@dreki-gg/taskman";
import { toKebabCase as toKebabCase3 } from "@dreki-gg/taskman";
function registerRevisePlanTool(pi, runPlanIO, callbacks) {
  pi.registerTool({
    name: "revise_plan",
    label: "Revise Plan",
    description: "Rewrite an existing plan in place by name — change its title, handoff, and/or tasks. Use after submit_plan when follow-up changes arrive, instead of creating a new plan.",
    promptSnippet: "Rewrite an existing plan in place (title/handoff/tasks) by name",
    promptGuidelines: [
      "Use revise_plan instead of submit_plan when a plan with the same name already exists and the user asks for follow-up changes.",
      "All content fields are optional — pass only what changes; omitted title/handoff/tasks are left as-is.",
      "When you pass tasks, it fully replaces the task set (tasks you omit are dropped). Status and notes are preserved for any task whose id is unchanged.",
      "Pass initiative / depends_on_plans to (re)link this plan to an initiative or change its plan-level dependencies; omit them to preserve the existing links."
    ],
    parameters: Type3.Object({
      plan: Type3.String({ description: "Plan name (or .plans/<name>) to revise" }),
      title: Type3.Optional(Type3.String({ description: "New human-readable plan title" })),
      handoff: Type3.Optional(Type3.String({ description: "New markdown content for HANDOFF.md" })),
      tasks: Type3.Optional(Type3.Array(Type3.Object({
        id: Type3.String({ description: "Stable task ID, e.g. t-001" }),
        description: Type3.String({
          description: "Short task label for progress display (≤60 chars)"
        }),
        details: Type3.Optional(Type3.String({ description: "Full implementation instructions for this task." })),
        depends_on: Type3.Optional(Type3.Array(Type3.String({ description: "Dependency task ID" })))
      }), { minItems: 1 })),
      initiative: Type3.Optional(Type3.String({ description: "Parent initiative name (kebab); omit to preserve." })),
      depends_on_plans: Type3.Optional(Type3.Array(Type3.String({ description: "Plan names this plan depends on (cross-initiative allowed)." })))
    }),
    async execute(_toolCallId, params) {
      const { plan, candidates } = await callbacks.resolvePlan({ name: params.plan });
      if (!plan) {
        const notFound = {
          error: "not_found",
          plan: params.plan,
          candidates
        };
        const hint = candidates.length ? ` In-progress: ${candidates.join(", ")}.` : "";
        return {
          content: [
            { type: "text", text: `Plan not found: ${params.plan}.${hint}` }
          ],
          details: notFound
        };
      }
      const now = new Date().toISOString();
      const newTitle = params.title ?? plan.title;
      const newHandoff = params.handoff ?? plan.handoff;
      let tasks = plan.tasks;
      if (params.tasks) {
        const previous = new Map(plan.tasks.map((task) => [task.id, task]));
        tasks = params.tasks.map((task) => {
          const existing = previous.get(task.id);
          return {
            _type: "task",
            id: task.id,
            description: task.description.slice(0, 60),
            details: task.details ?? "",
            status: existing?.status ?? "pending",
            origin: existing?.origin ?? "plan",
            depends_on: task.depends_on,
            notes: existing?.notes,
            created_at: existing?.created_at ?? now,
            updated_at: now
          };
        });
      }
      const meta = {
        _type: "meta",
        title: newTitle,
        plan_name: plan.planName,
        created_at: plan.tasks[0]?.created_at ?? now,
        base_commit: plan.base_commit
      };
      const revised = {
        title: newTitle,
        planName: plan.planName,
        handoff: newHandoff,
        tasks,
        base_commit: plan.base_commit
      };
      const planDir = `.plans/${plan.planName}`;
      const newInitiative = params.initiative ? toKebabCase3(params.initiative) : undefined;
      const newDependsOn = params.depends_on_plans?.map(toKebabCase3);
      await runPlanIO(Effect4.gen(function* () {
        yield* writeTasksJsonl3(planDir, meta, tasks);
        yield* saveHandoff2(planDir, newHandoff);
        const manifest = yield* readPlansManifest3();
        const current = manifest.find((entry) => entry.name === plan.planName);
        const oldInitiative = current?.initiative;
        yield* upsertPlanEntry2(plan.planName, {
          status: current?.status ?? "in-progress",
          title: newTitle,
          initiative: newInitiative,
          depends_on: newDependsOn
        });
        yield* reconcilePlanStatus(plan.planName, isPlanFinalizable(tasks), newTitle);
        yield* reconcileInitiativeForPlan2(plan.planName);
        if (newInitiative && oldInitiative && oldInitiative !== newInitiative) {
          yield* reconcileInitiativeStatus(oldInitiative);
        }
      }));
      callbacks.onPlanRevised(planDir, revised);
      const changed = [
        params.title ? "title" : undefined,
        params.handoff ? "handoff" : undefined,
        params.tasks ? "tasks" : undefined
      ].filter(Boolean);
      return {
        content: [
          {
            type: "text",
            text: `Plan "${newTitle}" revised (${changed.join(", ") || "no changes"}) in ${planDir}.`
          }
        ],
        details: { planDir, plan: revised, changed }
      };
    },
    renderCall(args, theme) {
      const name = args.plan ?? "plan";
      let content = theme.fg("toolTitle", theme.bold("revise_plan "));
      content += theme.fg("accent", name);
      return new Text3(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      const plan = details?.plan;
      if (!plan)
        return new Text3(theme.fg("success", "✓ Plan revised"), 0, 0);
      const changed = details?.changed?.length ? ` (${details.changed.join(", ")})` : "";
      const lines = [
        theme.fg("success", "✓ ") + theme.fg("accent", theme.bold(plan.title)) + theme.fg("dim", changed),
        ""
      ];
      for (const task of plan.tasks)
        lines.push(`  ${theme.fg("muted", task.id)} ${task.description}`);
      return new Text3(lines.join(`
`), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/preview-prototype.ts
import { Text as Text4 } from "@earendil-works/pi-tui";
import { Type as Type4 } from "typebox";
import { Effect as Effect5 } from "effect";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { FileSystem as FileSystem2 } from "@dreki-gg/taskman";

// extensions/plan-mode/html/render.ts
function escapeHtml(value) {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function isFullDocument(markup) {
  return /<!doctype\s+html|<html[\s>]/i.test(markup);
}
function buildPrototypeDocument(title, html) {
  const markup = html.trim();
  if (isFullDocument(markup))
    return markup;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
</head>
<body>
${markup}
</body>
</html>`;
}

// extensions/plan-mode/tools/preview-prototype.ts
import { toKebabCase as toKebabCase4 } from "@dreki-gg/taskman";
var PREVIEW_DIR = ".plans/_prototypes";
function openInBrowser(filePath) {
  const command = process.platform === "darwin" ? "open" : process.platform === "win32" ? "start" : "xdg-open";
  try {
    const child = spawn(command, [filePath], {
      detached: true,
      stdio: "ignore",
      shell: process.platform === "win32"
    });
    child.on("error", () => {});
    child.unref();
  } catch {}
}
function registerPreviewPrototypeTool(pi, runPlanIO) {
  pi.registerTool({
    name: "preview_prototype",
    label: "Preview Prototype",
    description: "Open a freeform HTML prototype for review during planning. You write the HTML — any markup, styles, fonts, and scripts you want — and the tool just persists and opens it.",
    promptSnippet: "Open a freeform HTML prototype for the user to review",
    promptGuidelines: [
      "Use preview_prototype during planning for visual/UI/layout/style work, before submit_plan.",
      "The prototype is a convergence aid — show it so the user can react before the plan hardens.",
      "You have full freedom over the HTML: there is no template engine and no imposed theme. Avoid generic boilerplate — design something that fits the actual product.",
      "For real design taste, consider delegating the markup to the ux-designer subagent and passing its HTML straight through.",
      "Pass a complete, self-contained HTML document (doctype + html/head/body). Inline any styles or scripts; assume nothing about a host page."
    ],
    parameters: Type4.Object({
      title: Type4.String({ description: "Short title for the prototype" }),
      intent: Type4.String({
        description: "One-line description of what this prototype is showing"
      }),
      html: Type4.String({
        description: "Complete, self-contained HTML document for the prototype (your own markup, styles, and scripts). A bare fragment is also accepted and wrapped in a minimal unstyled shell."
      })
    }),
    async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
      const slug = toKebabCase4(params.title) || "prototype";
      const filePath = join(PREVIEW_DIR, `${slug}.html`);
      const html = buildPrototypeDocument(params.title, params.html);
      await runPlanIO(Effect5.gen(function* () {
        const fs = yield* FileSystem2;
        yield* fs.makeDir(PREVIEW_DIR);
        yield* fs.writeFileString(filePath, html);
      }));
      openInBrowser(filePath);
      ctx?.ui?.notify(`Prototype written to ${filePath} — opening for review.`, "info");
      return {
        content: [
          {
            type: "text",
            text: `Prototype "${params.title}" rendered to ${filePath} and opened. Ask the user for feedback before submitting the plan.`
          }
        ],
        details: { filePath, title: params.title }
      };
    },
    renderCall(args, theme) {
      const title = args.title ?? "prototype";
      let content = theme.fg("toolTitle", theme.bold("preview_prototype "));
      content += theme.fg("accent", title);
      return new Text4(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const filePath = result.details?.filePath;
      const label = filePath ? `✓ Prototype → ${filePath}` : "✓ Prototype rendered";
      return new Text4(theme.fg("success", label), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/update-task.ts
import { StringEnum } from "@earendil-works/pi-ai";
import { Text as Text5 } from "@earendil-works/pi-tui";
import { Type as Type5 } from "typebox";
function soft(text, details) {
  return { content: [{ type: "text", text }], details };
}
function registerUpdateTaskTool(pi, callbacks) {
  pi.registerTool({
    name: "update_task",
    label: "Update Task",
    description: "Mark a plan task as done, skipped, or blocked. If blocked, execution pauses for user intervention.",
    promptSnippet: "Mark a plan task as done, skipped, or blocked",
    promptGuidelines: [
      "Call update_task after completing each plan task before moving to the next.",
      "Always include notes summarizing what was done, why skipped, or why blocked.",
      'Use update_task with status "blocked" and explain the reason in notes if a task cannot be completed.'
    ],
    parameters: Type5.Object({
      task_id: Type5.String({ description: "Task ID (for example, t-001)" }),
      status: StringEnum(["done", "skipped", "blocked"]),
      notes: Type5.Optional(Type5.String({ description: "What was done, why skipped, or why blocked" })),
      plan: Type5.Optional(Type5.String({
        description: "Plan name (or .plans/<name>) to target. Only needed to disambiguate when multiple plans are in-progress; otherwise the active / sole in-progress plan is used."
      }))
    }),
    async execute(_toolCallId, params) {
      const { plan, candidates } = await callbacks.resolvePlan({ name: params.plan });
      if (!plan) {
        const hint = candidates.length > 1 ? ` Multiple in-progress plans (${candidates.join(", ")}) — pass { plan: "<name>" } to choose.` : " No in-progress plan found in .plans/plans.jsonl.";
        return soft(`Skipped task tracking — no active plan.${hint}`, {
          skipped: true,
          candidates
        });
      }
      const task = plan.tasks.find((candidate) => candidate.id === params.task_id);
      if (!task) {
        const ids = plan.tasks.map((candidate) => candidate.id).join(", ");
        return soft(`Task not found: ${params.task_id}. Valid ids: ${ids || "(none)"}`, {
          error: "not_found",
          task_id: params.task_id
        });
      }
      if (task.status === params.status) {
        return soft(`Task ${params.task_id} already ${params.status} (no-op).`, {
          task_id: params.task_id,
          status: params.status,
          description: task.description
        });
      }
      const wasCorrection = task.status !== "pending";
      const priorStatus = task.status;
      await callbacks.onTaskUpdated(params.task_id, params.status, params.notes);
      const details = {
        task_id: params.task_id,
        status: params.status,
        notes: params.notes,
        description: task.description
      };
      if (params.status === "blocked") {
        return {
          content: [
            {
              type: "text",
              text: `Task ${params.task_id} blocked. Execution paused — waiting for user input.`
            }
          ],
          details,
          terminate: true
        };
      }
      const done = plan.tasks.filter((candidate) => candidate.status === "done").length;
      const skipped = plan.tasks.filter((candidate) => candidate.status === "skipped").length;
      const resolved = done + skipped;
      const next = plan.tasks.find((candidate) => candidate.status === "pending");
      const statusEmoji = params.status === "done" ? "✓" : "⊘";
      const verb = wasCorrection ? `corrected (${priorStatus} → ${params.status})` : params.status;
      let text = `${statusEmoji} Task ${params.task_id} ${verb}. Progress: ${resolved}/${plan.tasks.length}`;
      if (params.notes)
        text += ` — ${params.notes}`;
      text += next ? `

Next task ${next.id}: ${next.description}` : `

All tasks resolved!`;
      return { content: [{ type: "text", text }], details };
    },
    renderCall(args, theme) {
      const taskId = args.task_id ?? "?";
      const status = args.status ?? "";
      let content = theme.fg("toolTitle", theme.bold("update_task "));
      content += theme.fg("muted", taskId);
      if (status)
        content += " " + theme.fg(status === "done" ? "success" : status === "skipped" ? "warning" : "error", status);
      return new Text5(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details)
        return new Text5(theme.fg("dim", "Updated"), 0, 0);
      const statusMap = {
        done: theme.fg("success", "✓"),
        skipped: theme.fg("warning", "⊘"),
        blocked: theme.fg("error", "✗")
      };
      return new Text5(`${statusMap[details.status ?? ""] ?? ""} Task ${details.task_id}: ${details.description ?? ""}`, 0, 0);
    }
  });
}

// extensions/plan-mode/tools/update-tasks.ts
import { StringEnum as StringEnum2 } from "@earendil-works/pi-ai";
import { Text as Text6 } from "@earendil-works/pi-tui";
import { Type as Type6 } from "typebox";
function soft2(text, details) {
  return { content: [{ type: "text", text }], details };
}
function registerUpdateTasksTool(pi, callbacks) {
  pi.registerTool({
    name: "update_tasks",
    label: "Update Tasks",
    description: "Mark several plan tasks done or skipped in one call. Use when you finished multiple tasks in a turn. Cannot block — use update_task for that.",
    promptSnippet: "Mark multiple plan tasks done or skipped in one call",
    promptGuidelines: [
      "Use update_tasks to resolve several finished tasks at once instead of repeated update_task calls.",
      "Each item is { task_id, status: done|skipped, notes? }. To block a task, use update_task instead.",
      "Always include notes summarizing what was done or why skipped."
    ],
    parameters: Type6.Object({
      updates: Type6.Array(Type6.Object({
        task_id: Type6.String({ description: "Task ID (for example, t-001)" }),
        status: StringEnum2(["done", "skipped"]),
        notes: Type6.Optional(Type6.String({ description: "What was done or why skipped" }))
      }), { description: "Tasks to mark, each with its own status and notes", minItems: 1 }),
      plan: Type6.Optional(Type6.String({
        description: "Plan name (or .plans/<name>) to target. Only needed to disambiguate when multiple plans are in-progress; otherwise the active / sole in-progress plan is used."
      }))
    }),
    async execute(_toolCallId, params) {
      const { plan, candidates } = await callbacks.resolvePlan({ name: params.plan });
      if (!plan) {
        const hint = candidates.length > 1 ? ` Multiple in-progress plans (${candidates.join(", ")}) — pass { plan: "<name>" } to choose.` : " No in-progress plan found in .plans/plans.jsonl.";
        return soft2(`Skipped task tracking — no active plan.${hint}`, {
          skipped: true,
          candidates
        });
      }
      const results = [];
      const accepted = [];
      for (const update of params.updates) {
        const task = plan.tasks.find((candidate) => candidate.id === update.task_id);
        if (!task) {
          results.push({ task_id: update.task_id, outcome: "not_found" });
          continue;
        }
        if (task.status === update.status) {
          results.push({ task_id: update.task_id, outcome: "noop", status: update.status });
          continue;
        }
        results.push({
          task_id: update.task_id,
          outcome: "updated",
          status: update.status,
          prior: task.status
        });
        accepted.push({ taskId: update.task_id, status: update.status, notes: update.notes });
      }
      if (accepted.length > 0)
        await callbacks.onTasksUpdated(accepted);
      const updated = results.filter((r) => r.outcome === "updated");
      const noop = results.filter((r) => r.outcome === "noop");
      const notFound = results.filter((r) => r.outcome === "not_found");
      const done = plan.tasks.filter((candidate) => candidate.status === "done").length;
      const skipped = plan.tasks.filter((candidate) => candidate.status === "skipped").length;
      const resolved = done + skipped;
      const next = plan.tasks.find((candidate) => candidate.status === "pending");
      const parts = [`Updated ${updated.length} task(s).`];
      if (noop.length)
        parts.push(`${noop.length} no-op.`);
      if (notFound.length) {
        const ids = plan.tasks.map((candidate) => candidate.id).join(", ");
        parts.push(`Not found: ${notFound.map((r) => r.task_id).join(", ")} (valid: ${ids}).`);
      }
      let text = parts.join(" ");
      text += ` Progress: ${resolved}/${plan.tasks.length}`;
      text += next ? `

Next task ${next.id}: ${next.description}` : `

All tasks resolved!`;
      return { content: [{ type: "text", text }], details: { results } };
    },
    renderCall(args, theme) {
      const updates = args.updates ?? [];
      let content = theme.fg("toolTitle", theme.bold("update_tasks "));
      content += theme.fg("muted", updates.map((u) => u.task_id ?? "?").join(", "));
      return new Text6(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      const results = details?.results ?? [];
      if (results.length === 0)
        return new Text6(theme.fg("dim", "Updated"), 0, 0);
      const icon = {
        done: theme.fg("success", "✓"),
        skipped: theme.fg("warning", "⊘")
      };
      const line = results.map((r) => {
        if (r.outcome === "not_found")
          return theme.fg("error", `✗ ${r.task_id}`);
        if (r.outcome === "noop")
          return theme.fg("dim", `= ${r.task_id}`);
        return `${icon[r.status ?? ""] ?? ""} ${r.task_id}`;
      }).join("  ");
      return new Text6(line, 0, 0);
    }
  });
}

// extensions/plan-mode/tools/add-task.ts
import { Text as Text7 } from "@earendil-works/pi-tui";
import { Type as Type7 } from "typebox";
import { nextTaskId } from "@dreki-gg/taskman";
function registerAddTaskTool(pi, callbacks) {
  pi.registerTool({
    name: "add_task",
    label: "Add Task",
    description: "Capture a follow-up task you discovered while implementing. It is recorded as a deferred task for the user to review later — it is NOT executed in this run.",
    promptSnippet: "Capture a discovered follow-up as a deferred task for later review",
    promptGuidelines: [
      "Use add_task when you notice worthwhile work outside the current plan while implementing.",
      "Discovered tasks are deferred for the user to review — do NOT implement them now; continue with the planned tasks.",
      "Give a clear reason so the user can decide whether the follow-up is worth doing."
    ],
    parameters: Type7.Object({
      description: Type7.String({ description: "Short task label (≤60 chars)" }),
      reason: Type7.String({
        description: "Why this follow-up matters — what you noticed and why it is worth doing"
      }),
      details: Type7.Optional(Type7.String({ description: "Optional fuller implementation notes for the follow-up" })),
      depends_on: Type7.Optional(Type7.Array(Type7.String({ description: "Dependency task ID" }))),
      plan: Type7.Optional(Type7.String({
        description: "Plan name (or .plans/<name>) to target. Only needed to disambiguate when multiple plans are in-progress."
      }))
    }),
    async execute(_toolCallId, params) {
      const { plan, candidates } = await callbacks.resolvePlan({ name: params.plan });
      if (!plan) {
        const hint = candidates.length > 1 ? ` Multiple in-progress plans (${candidates.join(", ")}) — pass { plan: "<name>" } to choose.` : " No in-progress plan found in .plans/plans.jsonl.";
        const details = { skipped: true, candidates };
        return {
          content: [
            { type: "text", text: `Skipped follow-up capture — no active plan.${hint}` }
          ],
          details
        };
      }
      const now = new Date().toISOString();
      const task = {
        _type: "task",
        id: nextTaskId(plan.tasks.map((candidate) => candidate.id)),
        description: params.description.slice(0, 60),
        details: params.details ?? "",
        status: "deferred",
        origin: "discovered",
        depends_on: params.depends_on,
        notes: params.reason,
        created_at: now,
        updated_at: now
      };
      await callbacks.onTaskAdded(task);
      const deferred = plan.tasks.filter((candidate) => candidate.status === "deferred").length;
      return {
        content: [
          {
            type: "text",
            text: `Captured follow-up ${task.id}: ${task.description} (deferred for review). ${deferred} follow-up(s) pending. Continue with the planned tasks — do not implement this now.`
          }
        ],
        details: { task_id: task.id, description: task.description, reason: params.reason }
      };
    },
    renderCall(args, theme) {
      const description = args.description ?? "";
      let content = theme.fg("toolTitle", theme.bold("add_task "));
      content += theme.fg("accent", "+ ");
      content += description;
      return new Text7(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details)
        return new Text7(theme.fg("dim", "Follow-up captured"), 0, 0);
      return new Text7(theme.fg("accent", "+ ") + `${theme.fg("muted", details.task_id ?? "")} ${details.description ?? ""} ` + theme.fg("dim", "(deferred)"), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/plan-status.ts
import { Text as Text8 } from "@earendil-works/pi-tui";
import { Type as Type8 } from "typebox";
var STATUS_GLYPH = {
  done: "✓",
  skipped: "⊘",
  blocked: "✗",
  pending: "○",
  deferred: "+"
};
function registerPlanStatusTool(pi, callbacks) {
  pi.registerTool({
    name: "plan_status",
    label: "Plan Status",
    description: "Read-only snapshot of the active plan: progress counts and every task id + status. Use to check whether a plan is active and what the valid task ids are before calling update_task.",
    promptSnippet: "Show the active plan: progress + task ids/statuses",
    promptGuidelines: [
      "Call plan_status when unsure whether a plan is active or which task ids exist — it is read-only and never mutates state.",
      "Prefer it over guessing task ids; the returned ids are what update_task expects.",
      "When it reports multiple in-progress plans, call set_active_plan to pin one before update_task / add_task."
    ],
    parameters: Type8.Object({
      plan: Type8.Optional(Type8.String({
        description: "Plan name (or .plans/<name>) to inspect. Only needed to disambiguate when multiple plans are in-progress."
      }))
    }),
    async execute(_toolCallId, params) {
      const { plan, candidates } = await callbacks.resolvePlan({ name: params.plan });
      if (!plan) {
        if (candidates.length > 1 && callbacks.listInProgress) {
          const summaries = await callbacks.listInProgress();
          const rows = summaries.map((s) => {
            const flag = s.total > 0 && s.resolved === s.total ? "  ⚠ done?" : "";
            return `  ${s.resolved}/${s.total}  ${s.name} — ${s.title}${flag}`;
          }).join(`
`);
          const text2 = `No single active plan — ${summaries.length} in-progress. Pass { plan: "<name>" } or call set_active_plan to target one.
` + `Progress:
${rows}`;
          return {
            content: [{ type: "text", text: text2 }],
            details: { active: false, candidates, in_progress: summaries }
          };
        }
        const hint = candidates.length > 1 ? ` In-progress plans: ${candidates.join(", ")} — pass { plan: "<name>" }.` : " No in-progress plan found in .plans/plans.jsonl.";
        const noPlanDetails = { active: false, candidates };
        return {
          content: [{ type: "text", text: `No active plan.${hint}` }],
          details: noPlanDetails
        };
      }
      const counts = {
        done: 0,
        skipped: 0,
        blocked: 0,
        pending: 0,
        deferred: 0
      };
      for (const task of plan.tasks)
        counts[task.status] += 1;
      const resolved = counts.done + counts.skipped;
      const parts = [
        `done ${counts.done}`,
        `skipped ${counts.skipped}`,
        `pending ${counts.pending}`
      ];
      if (counts.blocked)
        parts.push(`blocked ${counts.blocked}`);
      if (counts.deferred)
        parts.push(`follow-up ${counts.deferred}`);
      const lines = plan.tasks.map((task) => `  ${STATUS_GLYPH[task.status]} ${task.id} [${task.status}] ${task.description}`);
      const text = `Plan: ${plan.title} (${plan.planName})
` + `Progress: ${resolved}/${plan.tasks.length} resolved — ${parts.join(", ")}
` + `Tasks:
${lines.join(`
`)}`;
      return {
        content: [{ type: "text", text }],
        details: {
          active: true,
          plan_name: plan.planName,
          title: plan.title,
          total: plan.tasks.length,
          counts,
          task_ids: plan.tasks.map((task) => task.id)
        }
      };
    },
    renderCall(args, theme) {
      const name = args.plan;
      let content = theme.fg("toolTitle", theme.bold("plan_status"));
      if (name)
        content += " " + theme.fg("muted", name);
      return new Text8(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details?.active)
        return new Text8(theme.fg("dim", "No active plan"), 0, 0);
      const resolved = (details.counts?.done ?? 0) + (details.counts?.skipped ?? 0);
      return new Text8(theme.fg("toolTitle", `${details.plan_name ?? "plan"} `) + theme.fg("muted", `${resolved}/${details.total ?? 0} resolved`), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/set-active-plan.ts
import { Text as Text9 } from "@earendil-works/pi-tui";
import { Type as Type9 } from "typebox";
function registerSetActivePlanTool(pi, callbacks) {
  pi.registerTool({
    name: "set_active_plan",
    label: "Set Active Plan",
    description: "Pin a plan as the active one so plan_status / update_task / add_task target it. Use when multiple plans are in-progress and you need to select one.",
    promptSnippet: "Pin a plan as active so tracking calls target it",
    promptGuidelines: [
      "Call set_active_plan when plan_status reports multiple in-progress plans and you need to select one before update_task / add_task.",
      "It is the tool form of the /plan focus command — it attaches the named plan into session state."
    ],
    parameters: Type9.Object({
      plan: Type9.String({ description: "Plan name (or .plans/<name>) to pin as active" })
    }),
    async execute(_toolCallId, params) {
      const { plan, candidates } = await callbacks.setActivePlan(params.plan);
      if (!plan) {
        const hint = candidates.length ? ` In-progress: ${candidates.join(", ")}.` : "";
        const notFound = {
          error: "not_found",
          plan: params.plan,
          candidates
        };
        return {
          content: [{ type: "text", text: `Plan not found: ${params.plan}.${hint}` }],
          details: notFound
        };
      }
      return {
        content: [
          {
            type: "text",
            text: `Active plan set to ${plan.title} (${plan.planName}).`
          }
        ],
        details: { active: true, plan_name: plan.planName, title: plan.title }
      };
    },
    renderCall(args, theme) {
      const name = args.plan ?? "plan";
      return new Text9(theme.fg("toolTitle", theme.bold("set_active_plan ")) + theme.fg("accent", name), 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details?.active)
        return new Text9(theme.fg("dim", "No plan set"), 0, 0);
      return new Text9(theme.fg("success", "✓ ") + theme.fg("accent", theme.bold(details.title ?? details.plan_name ?? "plan")), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/update-plan.ts
import { StringEnum as StringEnum3 } from "@earendil-works/pi-ai";
import { Text as Text10 } from "@earendil-works/pi-tui";
import { Type as Type10 } from "typebox";
import { readPlansManifest as readPlansManifest4, upsertPlanEntry as upsertPlanEntry3 } from "@dreki-gg/taskman";
import { reconcileInitiativeForPlan as reconcileInitiativeForPlan3 } from "@dreki-gg/taskman";
function normalizeName2(hint) {
  return hint.replace(/^\.plans\//, "").replace(/\/+$/, "").trim();
}
function registerUpdatePlanTool(pi, runPlanIO) {
  pi.registerTool({
    name: "update_plan",
    label: "Update Plan",
    description: "Set a plan-level status (done, superseded, abandoned, or reopen to in-progress) with an optional reason. Use to close a plan without a full execution run instead of hand-editing the registry.",
    promptSnippet: "Close or reopen a plan (done/superseded/abandoned/in-progress) with a reason",
    promptGuidelines: [
      "Use update_plan to close a plan that will not be executed to completion: superseded (another plan shipped it) or abandoned (rejected / won’t do).",
      "Always pass a reason for superseded/abandoned so the registry keeps honest history.",
      "Prefer update_task for per-task progress; update_plan is for the whole plan’s lifecycle."
    ],
    parameters: Type10.Object({
      plan: Type10.String({ description: "Plan name (or .plans/<name>) to update" }),
      status: StringEnum3(["in-progress", "done", "superseded", "abandoned"]),
      reason: Type10.Optional(Type10.String({ description: "Why — recorded in the registry (esp. superseded/abandoned)" }))
    }),
    async execute(_toolCallId, params) {
      const name = normalizeName2(params.plan);
      const manifest = await runPlanIO(readPlansManifest4());
      const existing = manifest.find((entry) => entry.name === name);
      if (!existing) {
        const names = manifest.map((entry) => entry.name).join(", ");
        const notFound = { error: "not_found", plan: name };
        return {
          content: [
            {
              type: "text",
              text: `Plan not found: ${name}. Known plans: ${names || "(none)"}`
            }
          ],
          details: notFound
        };
      }
      await runPlanIO(upsertPlanEntry3(name, {
        status: params.status,
        title: existing.title,
        reason: params.reason
      }));
      await runPlanIO(reconcileInitiativeForPlan3(name));
      const reasonSuffix = params.reason ? ` — ${params.reason}` : "";
      const okDetails = {
        plan: name,
        from: existing.status,
        status: params.status,
        reason: params.reason
      };
      return {
        content: [
          {
            type: "text",
            text: `Plan ${name}: ${existing.status} → ${params.status}${reasonSuffix}`
          }
        ],
        details: okDetails
      };
    },
    renderCall(args, theme) {
      const name = args.plan ?? "plan";
      const status = args.status ?? "";
      let content = theme.fg("toolTitle", theme.bold("update_plan "));
      content += theme.fg("accent", name);
      if (status)
        content += " " + theme.fg("muted", status);
      return new Text10(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details?.status)
        return new Text10(theme.fg("dim", "Plan updated"), 0, 0);
      const color = details.status === "done" ? "success" : details.status === "in-progress" ? "accent" : "warning";
      return new Text10(theme.fg("muted", `${details.plan ?? "plan"} `) + theme.fg("dim", `${details.from ?? ""} → `) + theme.fg(color, details.status), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/update-initiative.ts
import { StringEnum as StringEnum4 } from "@earendil-works/pi-ai";
import { Text as Text11 } from "@earendil-works/pi-tui";
import { Type as Type11 } from "typebox";
import {
  readInitiativesManifest as readInitiativesManifest2,
  upsertInitiativeEntry as upsertInitiativeEntry2
} from "@dreki-gg/taskman";
function normalizeName3(hint) {
  return hint.replace(/^\.plans\//, "").replace(/\/+$/, "").trim();
}
function registerUpdateInitiativeTool(pi, runPlanIO) {
  pi.registerTool({
    name: "update_initiative",
    label: "Update Initiative",
    description: "Set an initiative-level status (done, superseded, abandoned, or reopen to in-progress) with an optional reason.",
    promptSnippet: "Close or reopen an initiative (done/superseded/abandoned/in-progress)",
    promptGuidelines: [
      "Use update_initiative to close an initiative that will not complete via its plans: superseded (another initiative shipped it) or abandoned (won’t do).",
      "Always pass a reason for superseded/abandoned so the registry keeps honest history.",
      "An initiative usually reaches done automatically once every member plan is closed — prefer letting projection handle it."
    ],
    parameters: Type11.Object({
      initiative: Type11.String({ description: "Initiative name (or .plans/<name>) to update" }),
      status: StringEnum4(["in-progress", "done", "superseded", "abandoned"]),
      reason: Type11.Optional(Type11.String({ description: "Why — recorded in the registry (esp. superseded/abandoned)" }))
    }),
    async execute(_toolCallId, params) {
      const name = normalizeName3(params.initiative);
      const manifest = await runPlanIO(readInitiativesManifest2());
      const existing = manifest.find((entry) => entry.name === name);
      if (!existing) {
        const names = manifest.map((entry) => entry.name).join(", ");
        return {
          content: [
            {
              type: "text",
              text: `Initiative not found: ${name}. Known initiatives: ${names || "(none)"}`
            }
          ],
          details: { error: "not_found", initiative: name }
        };
      }
      await runPlanIO(upsertInitiativeEntry2(name, {
        status: params.status,
        title: existing.title,
        reason: params.reason
      }));
      const reasonSuffix = params.reason ? ` — ${params.reason}` : "";
      return {
        content: [
          {
            type: "text",
            text: `Initiative ${name}: ${existing.status} → ${params.status}${reasonSuffix}`
          }
        ],
        details: {
          initiative: name,
          from: existing.status,
          status: params.status,
          reason: params.reason
        }
      };
    },
    renderCall(args, theme) {
      const name = args.initiative ?? "initiative";
      const status = args.status ?? "";
      let content = theme.fg("toolTitle", theme.bold("update_initiative "));
      content += theme.fg("accent", name);
      if (status)
        content += " " + theme.fg("muted", status);
      return new Text11(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details?.status)
        return new Text11(theme.fg("dim", "Initiative updated"), 0, 0);
      const color = details.status === "done" ? "success" : details.status === "in-progress" ? "accent" : "warning";
      return new Text11(theme.fg("muted", `${details.initiative ?? "initiative"} `) + theme.fg("dim", `${details.from ?? ""} → `) + theme.fg(color, details.status), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/initiative-status.ts
import { Text as Text12 } from "@earendil-works/pi-tui";
import { Type as Type12 } from "typebox";
import { Effect as Effect6 } from "effect";
import { readPlansManifest as readPlansManifest5 } from "@dreki-gg/taskman";
import { readInitiativesManifest as readInitiativesManifest3 } from "@dreki-gg/taskman";
import { readTasksJsonl as readTasksJsonl3 } from "@dreki-gg/taskman";
import { initiativeRollup, membersOf } from "@dreki-gg/taskman";
function normalizeName4(hint) {
  return hint.replace(/^\.plans\//, "").replace(/\/+$/, "").trim();
}
function loadTaskCounts(plans) {
  return Effect6.gen(function* () {
    const counts = new Map;
    for (const plan of plans) {
      const snapshot = yield* Effect6.orElseSucceed(readTasksJsonl3(`.plans/${plan.name}`), () => {
        return;
      });
      const total = snapshot?.tasks.length ?? 0;
      const resolved = snapshot?.tasks.filter((t) => t.status === "done" || t.status === "skipped").length ?? 0;
      counts.set(plan.name, { resolved, total });
    }
    return counts;
  });
}
var STATUS_GLYPH2 = {
  "in-progress": "○",
  done: "✓",
  superseded: "\uD83D\uDD04",
  abandoned: "✗"
};
function registerInitiativeStatusTool(pi, runPlanIO) {
  pi.registerTool({
    name: "initiative_status",
    label: "Initiative Status",
    description: "Read-only snapshot of an initiative: member plans with task progress, status, and ready/blocked-by. Use to see what work is unblocked and can be picked up next.",
    promptSnippet: "Show an initiative: member plans, progress, and ready/blocked work",
    promptGuidelines: [
      "Call initiative_status to see which member plans are ready (dependencies satisfied) before dispatching work across sessions or subagents.",
      "It is read-only and never mutates state."
    ],
    parameters: Type12.Object({
      initiative: Type12.Optional(Type12.String({
        description: "Initiative name (or .plans/<name>). Omit to use the sole in-progress initiative."
      }))
    }),
    async execute(_toolCallId, params) {
      const hint = params.initiative ? normalizeName4(params.initiative) : undefined;
      const snapshot = await runPlanIO(Effect6.gen(function* () {
        const initiatives2 = yield* readInitiativesManifest3();
        const plans2 = yield* readPlansManifest5();
        return { initiatives: initiatives2, plans: plans2 };
      }));
      const { initiatives, plans } = snapshot;
      let targetName = hint;
      if (!targetName) {
        const inProgress = initiatives.filter((entry2) => entry2.status === "in-progress");
        if (inProgress.length === 1)
          targetName = inProgress[0].name;
        else {
          const rows = inProgress.map((entry2) => {
            const r = initiativeRollup(entry2.name, plans);
            return `  ${r.done}/${r.total} plans  ${entry2.name} — ${entry2.title} (ready ${r.ready}, blocked ${r.blocked})`;
          });
          const text2 = inProgress.length ? `No single active initiative — ${inProgress.length} in-progress. Pass { initiative: "<name>" }.
${rows.join(`
`)}` : "No in-progress initiative found in .plans/initiatives.jsonl.";
          return {
            content: [{ type: "text", text: text2 }],
            details: {
              active: false,
              in_progress: inProgress.map((e) => e.name)
            }
          };
        }
      }
      const entry = initiatives.find((e) => e.name === targetName);
      if (!entry) {
        const names = initiatives.map((e) => e.name).join(", ");
        return {
          content: [
            {
              type: "text",
              text: `Initiative not found: ${targetName}. Known: ${names || "(none)"}`
            }
          ],
          details: {
            active: false,
            error: "not_found",
            initiative: targetName
          }
        };
      }
      const rollup = initiativeRollup(entry.name, plans);
      const taskCounts = await runPlanIO(loadTaskCounts(membersOf(entry.name, plans)));
      const memberLines = rollup.members.map((m) => {
        const glyph = STATUS_GLYPH2[m.status] ?? "○";
        const tc = taskCounts.get(m.name);
        const progress = tc && tc.total > 0 ? ` ${tc.resolved}/${tc.total} tasks` : "";
        let readiness = "";
        if (m.status === "in-progress") {
          readiness = m.ready ? "  [ready]" : `  [blocked by ${m.blockedBy?.join(", ")}]`;
        }
        return `  ${glyph} ${m.name} [${m.status}]${progress}${readiness}`;
      });
      const text = `Initiative: ${entry.title} (${entry.name}) — ${entry.status}
` + `Plans: ${rollup.done}/${rollup.total} done — in-progress ${rollup.inProgress} (ready ${rollup.ready}, blocked ${rollup.blocked})` + (rollup.closed ? `, closed ${rollup.closed}` : "") + `
` + (memberLines.length ? `Member plans:
${memberLines.join(`
`)}` : "No member plans yet.");
      return {
        content: [{ type: "text", text }],
        details: {
          active: true,
          initiative: entry.name,
          status: entry.status,
          rollup,
          ready_plans: rollup.members.filter((m) => m.ready).map((m) => m.name)
        }
      };
    },
    renderCall(args, theme) {
      const name = args.initiative;
      let content = theme.fg("toolTitle", theme.bold("initiative_status"));
      if (name)
        content += " " + theme.fg("muted", name);
      return new Text12(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details?.active || !details.rollup)
        return new Text12(theme.fg("dim", "No active initiative"), 0, 0);
      const r = details.rollup;
      return new Text12(theme.fg("toolTitle", `${details.initiative ?? "initiative"} `) + theme.fg("muted", `${r.done}/${r.total} plans — ready ${r.ready}, blocked ${r.blocked}`), 0, 0);
    }
  });
}

// extensions/plan-mode/tools/reconcile-plans.ts
import { Text as Text13 } from "@earendil-works/pi-tui";
import { Type as Type13 } from "typebox";
import {
  applyInitiativeReconcile,
  applyReconcile,
  collectInitiativeDrift,
  collectPlanDrift
} from "@dreki-gg/taskman";
function describeRow(row) {
  const progress = row.hasTasks ? ` (${row.resolved}/${row.total})` : "";
  if (row.drift === "registry-only") {
    return `  ⚠ ${row.name} — registry ${row.registryStatus}, no tasks.jsonl (un-trackable)`;
  }
  if (row.drift === "orphan") {
    return `  ⚠ ${row.name}${progress} — tasks.jsonl with no registry entry (orphan)`;
  }
  if (row.drift === "status") {
    if (row.direction === "downgrade") {
      return `  ⚠ ${row.name}${progress} — registry ${row.registryStatus}, tasks say ${row.derivedStatus} (likely merged; mark tasks done — not auto-repaired)`;
    }
    return `  ✗ ${row.name}${progress} — registry ${row.registryStatus}, tasks say ${row.derivedStatus}`;
  }
  return `  ✓ ${row.name}${progress} — ${row.registryStatus} (in sync)`;
}
function registerReconcilePlansTool(pi, runPlanIO) {
  pi.registerTool({
    name: "reconcile_plans",
    label: "Reconcile Plans",
    description: "Walk every plan and report where the registry status disagrees with task state (drift), plus orphan task dirs and registry-only plans. Pass apply:true to repair safe in-progress↔done drift.",
    promptSnippet: "Detect/repair drift between tasks.jsonl and the plan registry",
    promptGuidelines: [
      "Use reconcile_plans to audit .plans/ when registry status looks stale (e.g. a fully-done plan still in-progress).",
      "Run it read-only first; pass apply:true once you have reviewed the reported drift.",
      "apply:true only records completion (in-progress→done). It never regresses a done plan back to in-progress — if a done plan shows incomplete tasks (work merged but tasks not marked), mark those tasks done instead."
    ],
    parameters: Type13.Object({
      apply: Type13.Optional(Type13.Boolean({
        description: "Repair status-drift by projecting derived task status into the registry."
      }))
    }),
    async execute(_toolCallId, params) {
      const rows = await runPlanIO(collectPlanDrift());
      const initiativeRows = await runPlanIO(collectInitiativeDrift());
      const drifted = rows.filter((row) => row.drift);
      const initiativeDrifted = initiativeRows.filter((row) => row.drift);
      let repaired = [];
      let initiativeRepaired = [];
      if (params.apply) {
        repaired = await runPlanIO(applyReconcile(rows));
        initiativeRepaired = await runPlanIO(applyInitiativeReconcile(await runPlanIO(collectInitiativeDrift())));
      }
      const lines = rows.map(describeRow);
      const initiativeLines = initiativeRows.map((row) => row.drift === "status" ? `  ✗ ${row.name} (initiative, ${row.members} plans) — registry ${row.registryStatus}, plans say ${row.derivedStatus}` : `  ✓ ${row.name} (initiative, ${row.members} plans) — ${row.registryStatus} (in sync)`);
      const statusDrift = drifted.filter((r) => r.drift === "status" && r.direction === "upgrade").length;
      const downgrades = drifted.filter((r) => r.drift === "status" && r.direction === "downgrade").length;
      const orphans = drifted.filter((r) => r.drift === "orphan").length;
      const registryOnly = drifted.filter((r) => r.drift === "registry-only").length;
      const totalDrift = drifted.length + initiativeDrifted.length;
      const header = params.apply ? `Reconciled ${repaired.length} plan(s) + ${initiativeRepaired.length} initiative(s).` : totalDrift === 0 ? "All plans and initiatives in sync." : `${totalDrift} drift issue(s) found (run with apply:true to repair status drift).`;
      const summary = [
        `status-drift ${statusDrift}`,
        `needs-tasks-done ${downgrades}`,
        `orphan ${orphans}`,
        `registry-only ${registryOnly}`
      ].join(", ");
      const initiativeBlock = initiativeLines.length ? `
Initiatives:
${initiativeLines.join(`
`)}` : "";
      const text = `${header}
${summary}
${lines.join(`
`)}${initiativeBlock}`;
      return {
        content: [{ type: "text", text }],
        details: {
          applied: Boolean(params.apply),
          repaired: repaired.map((r) => r.name),
          drift: drifted.map((r) => ({ name: r.name, kind: r.drift, direction: r.direction })),
          total: rows.length,
          initiative_repaired: initiativeRepaired.map((r) => r.name),
          initiative_drift: initiativeDrifted.map((r) => ({ name: r.name, kind: r.drift })),
          initiative_total: initiativeRows.length
        }
      };
    },
    renderCall(args, theme) {
      const apply = args.apply;
      let content = theme.fg("toolTitle", theme.bold("reconcile_plans"));
      if (apply)
        content += " " + theme.fg("warning", "apply");
      return new Text13(content, 0, 0);
    },
    renderResult(result, _options, theme) {
      const details = result.details;
      if (!details)
        return new Text13(theme.fg("dim", "Reconciled"), 0, 0);
      const driftCount = details.drift?.length ?? 0;
      if (details.applied) {
        return new Text13(theme.fg("success", `✓ repaired ${details.repaired?.length ?? 0}`) + theme.fg("muted", ` / ${details.total ?? 0} plans`), 0, 0);
      }
      return new Text13(driftCount === 0 ? theme.fg("success", `✓ ${details.total ?? 0} plans in sync`) : theme.fg("warning", `${driftCount} drift`) + theme.fg("muted", ` / ${details.total ?? 0} plans`), 0, 0);
    }
  });
}

// extensions/plan-mode/utils.ts
import {
  DESTRUCTIVE_PATTERNS,
  isSafeCommand as baseSafeCommand,
  parseCommandSegments
} from "@dreki-gg/pi-command-sandbox";
function isSafeCommand(command) {
  if (baseSafeCommand(command, {
    allowCommand: (cmd) => isMkdirPlans(cmd),
    allowCommandSubstitution: true,
    extraSafe: [
      /^\s*[\w.-]+(?:\s+[\w:-]+)*\s+(list|ls|show|view|get|describe|status|version)\b/i,
      /^\s*(true|false)\s*$/
    ]
  })) {
    return true;
  }
  return isReadOnlyDiscoveryCommand(command);
}
function isMkdirPlans(command) {
  return /^\s*mkdir\s+(-p\s+)?\.plans(\/|\\|\s|$)/.test(command);
}
function isReadOnlyDiscoveryCommand(command) {
  const segments = parseCommandSegments(command);
  if (segments.length === 0)
    return false;
  return segments.every((segment) => {
    if (segment.hasRedirect)
      return false;
    if (DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(segment.command)))
      return false;
    return isReadOnlyDiscoverySegment(segment.command);
  });
}
function isReadOnlyDiscoverySegment(command) {
  const words = command.trim().split(/\s+/);
  if (words.length === 0)
    return false;
  if (words[0] === "true" || words[0] === "false")
    return true;
  if (words[0] === "[" || words[0] === "test")
    return true;
  if (words.some((word) => word === "--help" || word === "-h" || word === "--version"))
    return true;
  const readOnlySubcommands = new Set([
    "describe",
    "get",
    "info",
    "inspect",
    "list",
    "ls",
    "search",
    "show",
    "status",
    "view",
    "whoami"
  ]);
  return words.slice(1).some((word) => readOnlySubcommands.has(word.toLowerCase()));
}
function isPlanPath(filePath) {
  const normalized = filePath.replace(/\\/g, "/");
  return /(?:^|\/)?\.plans\//.test(normalized);
}

// extensions/plan-mode/commands/list-plans.ts
import { PlanListing } from "@dreki-gg/taskman";
var {
  filterPlans,
  sortPlans,
  formatPlanList,
  loadPlanListItems,
  parseListArgs: parseArgs
} = PlanListing;
async function handleListPlans(ctx, runPlanIO, args) {
  const allItems = await runPlanIO(PlanListing.loadPlanListItems());
  if (allItems.length === 0) {
    ctx.ui.notify("No plans found in .plans/plans.jsonl", "info");
    return;
  }
  let filter = "all";
  let sort = "date-desc";
  if (args?.trim()) {
    const parsed = PlanListing.parseListArgs(args.trim());
    filter = parsed.filter;
    sort = parsed.sort;
  } else {
    const filterChoice = await ctx.ui.select("Filter plans by status:", [
      "All",
      "In-progress",
      "Done",
      "Superseded",
      "Abandoned"
    ]);
    if (!filterChoice)
      return;
    const filterMap = {
      All: "all",
      "In-progress": "in-progress",
      Done: "done",
      Superseded: "superseded",
      Abandoned: "abandoned"
    };
    filter = filterMap[filterChoice] ?? "all";
    const sortChoice = await ctx.ui.select("Sort by:", [
      "Newest first",
      "Oldest first",
      "Most tasks",
      "Name"
    ]);
    if (!sortChoice)
      return;
    const sortMap = {
      "Newest first": "date-desc",
      "Oldest first": "date-asc",
      "Most tasks": "tasks",
      Name: "name"
    };
    sort = sortMap[sortChoice] ?? "date-desc";
  }
  const sorted = PlanListing.sortPlans(PlanListing.filterPlans(allItems, filter), sort);
  ctx.ui.notify(PlanListing.formatPlanList(sorted, filter, sort), "info");
}

// extensions/plan-mode/commands/list-initiatives.ts
import { InitiativeListing } from "@dreki-gg/taskman";
async function handleListInitiatives(ctx, runPlanIO, args) {
  const items = await runPlanIO(InitiativeListing.loadInitiativeListItems());
  if (items.length === 0) {
    ctx.ui.notify("No initiatives found in .plans/initiatives.jsonl", "info");
    return;
  }
  let filter = "all";
  if (args?.trim()) {
    filter = InitiativeListing.parseInitiativeFilter(args.trim());
  } else {
    const choice = await ctx.ui.select("Filter initiatives by status:", [
      "All",
      "In-progress",
      "Done",
      "Superseded",
      "Abandoned"
    ]);
    if (!choice)
      return;
    const map = {
      All: "all",
      "In-progress": "in-progress",
      Done: "done",
      Superseded: "superseded",
      Abandoned: "abandoned"
    };
    filter = map[choice] ?? "all";
  }
  ctx.ui.notify(InitiativeListing.formatInitiativeList(InitiativeListing.filterInitiatives(items, filter), filter), "info");
}

// extensions/plan-mode/references/plan-index.ts
var DEFAULT_TTL_MS = 2000;
function createPlanReferenceIndex(runPlanIO, ttlMs = DEFAULT_TTL_MS) {
  let items = [];
  let loadedAt = 0;
  let inflight;
  const load = async () => {
    items = await runPlanIO(loadPlanListItems());
    loadedAt = Date.now();
  };
  const refresh = async () => {
    if (!inflight) {
      inflight = load().finally(() => {
        inflight = undefined;
      });
    }
    await inflight;
  };
  return {
    refresh,
    peek: () => items,
    async getItems() {
      if (Date.now() - loadedAt > ttlMs)
        await refresh();
      return items;
    }
  };
}

// extensions/plan-mode/references/autocomplete.ts
import { fuzzyFilter } from "@earendil-works/pi-tui";

// extensions/plan-mode/references/tokens.ts
var PLAN_TOKEN_PREFIX = "@plan:";
var SLUG_CHARS = "A-Za-z0-9_-";
function buildPlanToken(slug) {
  return `${PLAN_TOKEN_PREFIX}${slug}`;
}
function parsePlanSlug(token) {
  if (!token.startsWith(PLAN_TOKEN_PREFIX))
    return;
  const slug = token.slice(PLAN_TOKEN_PREFIX.length).trim();
  return slug || undefined;
}
var ACTIVE_RE = new RegExp(`(?:^|[\\s([{])(${PLAN_TOKEN_PREFIX}([${SLUG_CHARS}]*))$`);
var GLOBAL_RE = new RegExp(`(?:^|[\\s([{])(${PLAN_TOKEN_PREFIX}([${SLUG_CHARS}]+))`, "g");
function findActivePlanToken(textBeforeCursor) {
  const match = textBeforeCursor.match(ACTIVE_RE);
  if (!match)
    return;
  const token = match[1] ?? "";
  return {
    query: match[2] ?? "",
    token,
    tokenStart: textBeforeCursor.length - token.length
  };
}
function extractPlanReferences(text) {
  const tokens = [];
  const seen = new Set;
  for (const match of text.matchAll(GLOBAL_RE)) {
    const token = match[1];
    const slug = token ? parsePlanSlug(token) : undefined;
    if (token && slug && !seen.has(slug)) {
      seen.add(slug);
      tokens.push(token);
    }
  }
  return tokens;
}
function firstPlanReference(text) {
  const [first] = extractPlanReferences(text);
  return first ? parsePlanSlug(first) : undefined;
}

// extensions/plan-mode/references/autocomplete.ts
var MAX_SUGGESTIONS = 20;
var STATUS_ICON = {
  "in-progress": "\uD83D\uDD35",
  done: "✅",
  superseded: "\uD83D\uDD04",
  abandoned: "❌"
};
var STATUS_RANK = {
  "in-progress": 0,
  done: 1,
  superseded: 2,
  abandoned: 3
};
function byInProgressFirst(a, b) {
  const rank = STATUS_RANK[a.status] - STATUS_RANK[b.status];
  if (rank !== 0)
    return rank;
  return b.created_at.localeCompare(a.created_at);
}
function filterPlanReferences(items, query) {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) {
    return [...items].sort(byInProgressFirst).slice(0, MAX_SUGGESTIONS);
  }
  const prefixMatches = items.filter((item) => item.name.toLowerCase().startsWith(trimmed)).sort(byInProgressFirst);
  if (prefixMatches.length)
    return prefixMatches.slice(0, MAX_SUGGESTIONS);
  return fuzzyFilter(items, trimmed, (item) => `${item.name} ${item.title}`).slice(0, MAX_SUGGESTIONS);
}
function formatPlanSuggestion(item) {
  const progress = item.totalTasks > 0 ? `${item.doneTasks}/${item.totalTasks} tasks` : "no tasks";
  return {
    value: buildPlanToken(item.name),
    label: `${item.title}`,
    description: `${STATUS_ICON[item.status]} ${item.name} • ${item.status} • ${progress}`
  };
}
function createPlanReferenceAutocompleteProvider(current, index) {
  return {
    async getSuggestions(lines, cursorLine, cursorCol, options) {
      const line = lines[cursorLine] ?? "";
      const beforeCursor = line.slice(0, cursorCol);
      const active = findActivePlanToken(beforeCursor);
      if (!active)
        return current.getSuggestions(lines, cursorLine, cursorCol, options);
      const items = await index.getItems();
      if (options.signal.aborted)
        return null;
      const matches = filterPlanReferences(items, active.query);
      if (matches.length === 0) {
        return current.getSuggestions(lines, cursorLine, cursorCol, options);
      }
      return {
        prefix: active.token,
        items: matches.map(formatPlanSuggestion)
      };
    },
    applyCompletion(lines, cursorLine, cursorCol, item, prefix) {
      return current.applyCompletion(lines, cursorLine, cursorCol, item, prefix);
    },
    shouldTriggerFileCompletion(lines, cursorLine, cursorCol) {
      const line = lines[cursorLine] ?? "";
      const beforeCursor = line.slice(0, cursorCol);
      if (findActivePlanToken(beforeCursor))
        return false;
      return current.shouldTriggerFileCompletion?.(lines, cursorLine, cursorCol) ?? true;
    }
  };
}
function registerPlanReferenceAutocomplete(ctx, index) {
  ctx.ui.addAutocompleteProvider((current) => createPlanReferenceAutocompleteProvider(current, index));
}

// extensions/plan-mode/references/context.ts
import { Effect as Effect7 } from "effect";
import { readPlansManifest as readPlansManifest6 } from "@dreki-gg/taskman";
import { readTasksJsonl as readTasksJsonl4 } from "@dreki-gg/taskman";
import { loadHandoff as loadHandoff3 } from "@dreki-gg/taskman";
var TASK_ICON = {
  pending: "○",
  done: "✓",
  skipped: "⊘",
  blocked: "✗",
  deferred: "⏸"
};
function resolvePlanReference(slug) {
  return Effect7.gen(function* () {
    const manifest = yield* Effect7.orElseSucceed(readPlansManifest6(), () => []);
    const entry = manifest.find((candidate) => candidate.name === slug);
    if (!entry)
      return;
    const dir = `.plans/${slug}`;
    const snapshot = yield* Effect7.orElseSucceed(readTasksJsonl4(dir), () => {
      return;
    });
    const handoff = yield* loadHandoff3(dir);
    return {
      name: entry.name,
      title: entry.title,
      status: entry.status,
      tasks: snapshot?.tasks ?? [],
      handoff: handoff ?? ""
    };
  });
}
function buildPlanContextPack(name, title, status, tasks, handoff) {
  const done = tasks.filter((t) => t.status === "done" || t.status === "skipped").length;
  const taskLines = tasks.length ? tasks.map((t) => {
    const marker = t.origin === "discovered" ? " (discovered)" : "";
    const notes = t.notes ? `
   ${t.notes}` : "";
    return `${t.id}. ${TASK_ICON[t.status]} ${t.description}${marker}${notes}`;
  }).join(`
`) : "_(no tasks)_";
  return [
    `# Referenced plan: ${title} (\`${name}\`)`,
    `The user referenced this plan with \`@plan:${name}\`. Status: **${status}** — ${done}/${tasks.length} tasks done.`,
    `Use this as context. The source of truth is \`.plans/${name}/\` (tasks.jsonl + HANDOFF.md) — inspect it with tools if you need more detail.`,
    "",
    "## Tasks",
    "",
    taskLines,
    "",
    "## Handoff",
    "",
    handoff.trim() || "_(no handoff recorded)_"
  ].join(`
`);
}
function registerPlanReferenceContext(pi, runPlanIO) {
  pi.on("before_agent_start", async (event, ctx) => {
    const slug = firstPlanReference(event.prompt);
    if (!slug)
      return;
    const resolved = await runPlanIO(resolvePlanReference(slug));
    if (!resolved) {
      if (ctx.hasUI) {
        ctx.ui.notify(`plan-mode: no plan named "${slug}" for @plan:${slug}`, "warning");
      }
      return {
        message: {
          customType: "plan-reference-context",
          content: `The prompt referenced @plan:${slug}, but no plan with that name exists in .plans/plans.jsonl.`,
          display: true,
          details: { slug, resolved: false }
        }
      };
    }
    const content = buildPlanContextPack(resolved.name, resolved.title, resolved.status, resolved.tasks, resolved.handoff);
    if (ctx.hasUI) {
      ctx.ui.notify(`Attached plan reference: ${resolved.title} (${resolved.name}).`, "info");
    }
    return {
      message: {
        customType: "plan-reference-context",
        content,
        display: false,
        details: { slug, name: resolved.name, status: resolved.status, resolved: true }
      }
    };
  });
}

// extensions/plan-mode/index.ts
function planMode(pi) {
  const state = new PlanModeState;
  const runPlanIO = makePlanRuntime();
  const planReferenceIndex = createPlanReferenceIndex(runPlanIO);
  pi.registerFlag("plan", {
    description: "Start in plan mode (read-only + medium thinking)",
    type: "boolean",
    default: false
  });
  registerSubmitPlanTool(pi, runPlanIO, {
    onPlanSubmitted: (dir, submittedPlan) => {
      state.planDir = dir;
      state.plan = submittedPlan;
      state.persist(pi);
    }
  });
  registerRevisePlanTool(pi, runPlanIO, {
    resolvePlan: (opts) => resolveActivePlan(state, pi, runPlanIO, opts),
    onPlanRevised: (dir, revisedPlan) => {
      state.planDir = dir;
      state.plan = revisedPlan;
      state.persist(pi);
    }
  });
  registerSubmitInitiativeTool(pi, runPlanIO);
  registerPreviewPrototypeTool(pi, runPlanIO);
  const onTaskUpdated = async (taskId, status, notes) => {
    if (!state.plan || !state.planDir)
      return;
    const task = state.plan.tasks.find((candidate) => candidate.id === taskId);
    if (!task)
      return;
    task.status = status;
    task.updated_at = new Date().toISOString();
    if (notes)
      task.notes = notes;
    await runPlanIO(writeTasksJsonl4(state.planDir, {
      _type: "meta",
      title: state.plan.title,
      plan_name: state.plan.planName,
      created_at: state.plan.tasks[0]?.created_at ?? task.updated_at
    }, state.plan.tasks));
    await runPlanIO(reconcilePlanStatus2(state.plan.planName, isPlanFinalizable2(state.plan.tasks), state.plan.title));
    await runPlanIO(reconcileInitiativeForPlan4(state.plan.planName));
    state.persist(pi);
  };
  registerUpdateTaskTool(pi, {
    resolvePlan: (opts) => resolveActivePlan(state, pi, runPlanIO, opts),
    onTaskUpdated
  });
  registerUpdateTasksTool(pi, {
    resolvePlan: (opts) => resolveActivePlan(state, pi, runPlanIO, opts),
    onTasksUpdated: async (updates) => {
      if (!state.plan || !state.planDir)
        return;
      const now = new Date().toISOString();
      for (const { taskId, status, notes } of updates) {
        const task = state.plan.tasks.find((candidate) => candidate.id === taskId);
        if (!task)
          continue;
        task.status = status;
        task.updated_at = now;
        if (notes)
          task.notes = notes;
      }
      await runPlanIO(writeTasksJsonl4(state.planDir, {
        _type: "meta",
        title: state.plan.title,
        plan_name: state.plan.planName,
        created_at: state.plan.tasks[0]?.created_at ?? now
      }, state.plan.tasks));
      await runPlanIO(reconcilePlanStatus2(state.plan.planName, isPlanFinalizable2(state.plan.tasks), state.plan.title));
      await runPlanIO(reconcileInitiativeForPlan4(state.plan.planName));
      state.persist(pi);
    }
  });
  registerPlanStatusTool(pi, {
    resolvePlan: (opts) => resolveActivePlan(state, pi, runPlanIO, opts),
    listInProgress: async () => {
      const rows = await runPlanIO(collectPlanDrift2());
      return rows.filter((row) => row.registryStatus === "in-progress").map((row) => ({
        name: row.name,
        title: row.title ?? row.name,
        resolved: row.resolved ?? 0,
        total: row.total ?? 0
      }));
    }
  });
  registerSetActivePlanTool(pi, {
    setActivePlan: (name) => focusActivePlan(state, pi, runPlanIO, name)
  });
  registerUpdatePlanTool(pi, runPlanIO);
  registerUpdateInitiativeTool(pi, runPlanIO);
  registerInitiativeStatusTool(pi, runPlanIO);
  registerReconcilePlansTool(pi, runPlanIO);
  registerPlanReferenceContext(pi, runPlanIO);
  registerAddTaskTool(pi, {
    resolvePlan: (opts) => resolveActivePlan(state, pi, runPlanIO, opts),
    onTaskAdded: async (task) => {
      if (!state.plan || !state.planDir)
        return;
      state.plan.tasks.push(task);
      await runPlanIO(writeTasksJsonl4(state.planDir, {
        _type: "meta",
        title: state.plan.title,
        plan_name: state.plan.planName,
        created_at: state.plan.tasks[0]?.created_at ?? task.created_at
      }, state.plan.tasks));
      await runPlanIO(reconcilePlanStatus2(state.plan.planName, isPlanFinalizable2(state.plan.tasks), state.plan.title));
      await runPlanIO(reconcileInitiativeForPlan4(state.plan.planName));
      state.persist(pi);
    }
  });
  pi.registerCommand("plan", {
    description: 'Enter plan mode, optionally with a starting prompt. "/plan resume" picks up an existing plan; "/plan focus <name>" pins the active plan for tracking calls.',
    handler: async (args, ctx) => {
      const trimmed = args?.trim();
      if (trimmed === "resume") {
        await resumePlan(state, pi, ctx, runPlanIO);
        return;
      }
      if (trimmed?.startsWith("focus")) {
        const name = trimmed.slice("focus".length).trim();
        if (!name) {
          ctx.ui.notify("Usage: /plan focus <name>", "info");
          return;
        }
        const { plan, candidates } = await focusActivePlan(state, pi, runPlanIO, name);
        if (plan) {
          ctx.ui.notify(`Focused plan: ${plan.title} (${plan.planName})`, "info");
        } else {
          const hint = candidates.length ? ` In-progress: ${candidates.join(", ")}.` : "";
          ctx.ui.notify(`No plan named "${name}".${hint}`, "error");
        }
        return;
      }
      if (state.planEnabled || state.executing) {
        await exitPlanMode(state, pi, ctx);
        return;
      }
      await enterPlanMode(state, pi, ctx);
      if (trimmed)
        pi.sendUserMessage(trimmed);
    }
  });
  pi.registerCommand("plan-exec", {
    description: "Execute the current plan in a clean session",
    handler: async (_args, ctx) => {
      if (!state.planDir || !state.plan) {
        ctx.ui.notify("No plan to execute.", "error");
        return;
      }
      const taskList = state.plan.tasks.map((task) => `${task.id}. ${task.description}`).join(`
`);
      const first = state.plan.tasks.find((task) => task.status === "pending")?.id ?? state.plan.tasks[0]?.id;
      const kickoff = `Execute the following plan: "${state.plan.title}"

Tasks:
${taskList}

Start with ${first}. Call update_task after completing each task.`;
      await executeInNewSession(ctx, runPlanIO, state.planDir, state.plan, kickoff);
    }
  });
  pi.registerCommand("plans", {
    description: "List all plans with filtering and sorting. Usage: /plans [filter] [sort]. Filters: all, in-progress, done, superseded, abandoned. Sorts: newest, oldest, tasks, name.",
    handler: async (args, ctx) => {
      await handleListPlans(ctx, runPlanIO, args);
    }
  });
  pi.registerCommand("initiatives", {
    description: "List all initiatives with member-plan rollup. Usage: /initiatives [filter]. Filters: all, in-progress, done, superseded, abandoned.",
    handler: async (args, ctx) => {
      await handleListInitiatives(ctx, runPlanIO, args);
    }
  });
  pi.registerCommand("todos", {
    description: "Show current plan progress",
    handler: async (_args, ctx) => {
      if (!state.plan || state.plan.tasks.length === 0) {
        ctx.ui.notify("No plan yet. Use /plan to start planning.", "info");
        return;
      }
      const statusIcon = {
        pending: "○",
        done: "✓",
        skipped: "⊘",
        blocked: "✗",
        deferred: "⏸"
      };
      const list = state.plan.tasks.map((s) => {
        const marker = s.origin === "discovered" ? " (discovered)" : "";
        return `${s.id}. ${statusIcon[s.status]} ${s.description}${marker}`;
      }).join(`
`);
      ctx.ui.notify(`Plan Progress:
${list}`, "info");
    }
  });
  pi.registerShortcut(Key.ctrlAlt("p"), {
    description: "Toggle plan mode",
    handler: async (ctx) => {
      if (state.planEnabled || state.executing) {
        await exitPlanMode(state, pi, ctx);
      } else {
        await enterPlanMode(state, pi, ctx);
      }
    }
  });
  pi.on("tool_call", async (event) => {
    if (!state.planEnabled)
      return;
    if (event.toolName === "bash") {
      const command = event.input.command;
      if (!isSafeCommand(command)) {
        return {
          block: true,
          reason: `Plan mode: command blocked. Use /plan to exit plan mode first.
Command: ${command}`
        };
      }
    }
    if (event.toolName === "write" || event.toolName === "edit") {
      const path = event.input.path;
      if (!isPlanPath(path)) {
        return {
          block: true,
          reason: `Plan mode: writes are restricted to .plans/ directory only.
Path: ${path}`
        };
      }
    }
    if (event.toolName === "patch" || event.toolName === "apply_patch") {
      return {
        block: true,
        reason: `Plan mode: patch tools are disabled. Use /plan to exit plan mode first.`
      };
    }
  });
  pi.on("context", async (event) => {
    if (state.planEnabled)
      return;
    if (state.executing && state.executionStartIdx !== undefined) {
      return { messages: filterExecutionMessages(event.messages, state.executionStartIdx) };
    }
    return { messages: filterStalePlanMessages(event.messages) };
  });
  pi.on("before_agent_start", async () => {
    if (state.planEnabled) {
      return {
        message: {
          customType: "plan-mode-context",
          content: buildPlanModePrompt(),
          display: false
        }
      };
    }
    if (state.executing && state.plan) {
      const content = buildExecutionPrompt(state.plan);
      if (content) {
        return {
          message: { customType: "plan-execution-context", content, display: false }
        };
      }
    }
  });
  pi.on("agent_end", async (_event, ctx) => {
    if (state.executing && state.plan) {
      const blocked = state.plan.tasks.filter((s) => s.status === "blocked");
      if (blocked.length > 0) {
        const bs = blocked[0];
        let info = bs.notes ? `Task ${bs.id}: ${bs.description}
Reason: ${bs.notes}` : `Task ${bs.id}: ${bs.description}`;
        const pausedFollowups = deferredTasks(state.plan.tasks);
        if (pausedFollowups.length > 0) {
          info += `

Note: ${pausedFollowups.length} follow-up(s) captured for later review (/plan resume).`;
        }
        const choice = await ctx.ui.select(`Task blocked — ${info}

What next?`, [
          "Skip this task",
          "Provide instructions",
          "Re-plan",
          "Abort execution"
        ]);
        if (choice === "Skip this task") {
          bs.status = "skipped";
          bs.updated_at = new Date().toISOString();
          await runPlanIO(writeTasksJsonl4(state.planDir, {
            _type: "meta",
            title: state.plan.title,
            plan_name: state.plan.planName,
            created_at: state.plan.tasks[0]?.created_at ?? bs.updated_at
          }, state.plan.tasks));
          updateUI(state, ctx);
          state.persist(pi);
          if (state.plan.tasks.some((s) => s.status === "pending")) {
            pi.sendUserMessage("The blocked task has been skipped. Continue with the next task.", {
              deliverAs: "followUp"
            });
          }
        } else if (choice === "Provide instructions") {
          const instructions = await ctx.ui.editor("Instructions for the blocked task:", "");
          if (instructions?.trim()) {
            bs.status = "pending";
            bs.notes = undefined;
            bs.updated_at = new Date().toISOString();
            await runPlanIO(writeTasksJsonl4(state.planDir, {
              _type: "meta",
              title: state.plan.title,
              plan_name: state.plan.planName,
              created_at: state.plan.tasks[0]?.created_at ?? bs.updated_at
            }, state.plan.tasks));
            updateUI(state, ctx);
            state.persist(pi);
            pi.sendUserMessage(`Retry task ${bs.id} with these additional instructions: ${instructions.trim()}`, { deliverAs: "followUp" });
          }
          return;
        } else if (choice === "Re-plan") {
          await enterPlanMode(state, pi, ctx);
          pi.sendUserMessage(`Task ${bs.id} was blocked: ${bs.notes ?? "no details"}. Re-analyze and create a revised plan.`, { deliverAs: "followUp" });
          return;
        } else if (choice === "Abort execution") {
          await exitPlanMode(state, pi, ctx);
          return;
        }
      }
      const deferred = deferredTasks(state.plan.tasks);
      if (activeTasksResolved(state.plan.tasks) && deferred.length > 0) {
        if (state.planDir) {
          await runPlanIO(writeTasksJsonl4(state.planDir, {
            _type: "meta",
            title: state.plan.title,
            plan_name: state.plan.planName,
            created_at: state.plan.tasks[0]?.created_at ?? new Date().toISOString()
          }, state.plan.tasks));
        }
        const followups = deferred.map((s) => {
          const label = `${s.id}. ⏸ ${s.description}`;
          return s.notes ? `${label}
   ${s.notes}` : label;
        }).join(`
`);
        const followSummary = [
          `**Plan tasks complete — ${deferred.length} follow-up(s) discovered (kept for later)**`,
          "",
          "Run `/plan resume` to review and decide whether to implement them.",
          "",
          "## Discovered follow-ups",
          "",
          followups
        ].join(`
`);
        pi.sendMessage({ customType: "plan-followups", content: followSummary, display: true }, { triggerTurn: false });
        const { previousModel: dpm, previousThinking: dpt } = state;
        restorePreviousTools(state, pi);
        state.exitPreservingPlan();
        if (dpm)
          await switchModel(pi, ctx, dpm);
        if (dpt)
          pi.setThinkingLevel(dpt);
        updateUI(state, ctx);
        state.persist(pi);
        return;
      }
      const allResolved = state.plan.tasks.every((s) => s.status === "done" || s.status === "skipped");
      if (allResolved) {
        if (state.planDir) {
          await runPlanIO(upsertPlanEntry4(state.plan.planName, { status: "done", title: state.plan.title }));
          await runPlanIO(reconcileInitiativeForPlan4(state.plan.planName));
          await runPlanIO(writeTasksJsonl4(state.planDir, {
            _type: "meta",
            title: state.plan.title,
            plan_name: state.plan.planName,
            created_at: state.plan.tasks[0]?.created_at ?? new Date().toISOString()
          }, state.plan.tasks));
        }
        const done = state.plan.tasks.filter((s) => s.status === "done").length;
        const skipped = state.plan.tasks.filter((s) => s.status === "skipped").length;
        const total = state.plan.tasks.length;
        const stats = skipped > 0 ? `${done}/${total} done, ${skipped} skipped` : `${done}/${total} done`;
        const changeSummary = state.plan.tasks.map((s) => {
          const icon = s.status === "done" ? "✓" : "⊘";
          const label = `${s.id}. ${icon} ${s.description}`;
          return s.notes ? `${label}
   ${s.notes}` : label;
        }).join(`
`);
        const summary = [
          `**Plan Complete!** ✓ — ${state.plan.title}`,
          "",
          `> ${stats}`,
          "",
          "## Summary",
          "",
          changeSummary
        ].join(`
`);
        pi.sendMessage({ customType: "plan-complete", content: summary, display: true }, { triggerTurn: false });
        const { previousModel: pm, previousThinking: pt } = state;
        restorePreviousTools(state, pi);
        state.reset();
        if (pm)
          await switchModel(pi, ctx, pm);
        if (pt)
          pi.setThinkingLevel(pt);
        updateUI(state, ctx);
        state.persist(pi);
        return;
      }
      return;
    }
  });
  pi.on("session_start", async (_event, ctx) => {
    if (pi.getFlag("plan") === true)
      state.planEnabled = true;
    state.restore(ctx.sessionManager.getEntries());
    await planReferenceIndex.refresh();
    registerPlanReferenceAutocomplete(ctx, planReferenceIndex);
    const pending = await runPlanIO(readAndClearExecPending());
    if (pending) {
      state.planDir = pending.planDir;
      {
        const snapshot = await runPlanIO(readTasksJsonl5(pending.planDir));
        state.plan = snapshot ? {
          title: snapshot.meta.title,
          planName: snapshot.meta.plan_name,
          handoff: await runPlanIO(loadHandoff4(pending.planDir)) ?? "",
          tasks: snapshot.tasks,
          base_commit: snapshot.meta.base_commit
        } : undefined;
      }
      if (state.plan) {
        state.executing = true;
        state.planEnabled = false;
        enableExecutionTools(state, pi);
        await switchModel(pi, ctx, pending.config.model);
        pi.setThinkingLevel(pending.config.thinking);
        updateUI(state, ctx);
        state.persist(pi);
        return;
      }
    }
    if (!state.plan) {
      await resolveActivePlan(state, pi, runPlanIO);
    }
    if (state.planEnabled) {
      enablePlanTools(state, pi);
      await switchModel(pi, ctx, PLAN_MODEL);
      pi.setThinkingLevel(PLAN_THINKING);
    } else if (state.executing) {
      enableExecutionTools(state, pi);
      await switchModel(pi, ctx, EXEC_MODEL);
      pi.setThinkingLevel(EXEC_THINKING);
    }
    updateUI(state, ctx);
  });
}
export {
  planMode as default
};
