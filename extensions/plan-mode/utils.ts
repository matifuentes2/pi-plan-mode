/**
 * Pure utility functions for plan mode.
 *
 * Command sandboxing is delegated to @dreki-gg/pi-command-sandbox.
 */

import {
  DESTRUCTIVE_PATTERNS,
  isSafeCommand as baseSafeCommand,
  parseCommandSegments,
} from '@dreki-gg/pi-command-sandbox';

/**
 * Check if a command is safe for plan mode.
 *
 * Delegates to the shared command sandbox with a custom allow rule
 * for `mkdir -p .plans/` (planner needs to create plan directories).
 */
export function isSafeCommand(command: string): boolean {
  if (
    baseSafeCommand(command, {
      allowCommand: (cmd) => isMkdirPlans(cmd),
      allowCommandSubstitution: true,
      extraSafe: [
        // Common CLIs use subcommands for read-only discovery, e.g.
        // `neon projects list -o json` or `gh repo view --json name`.
        /^\s*[\w.-]+(?:\s+[\w:-]+)*\s+(list|ls|show|view|get|describe|status|version)\b/i,
        /^\s*(true|false)\s*$/,
      ],
    })
  ) {
    return true;
  }

  return isReadOnlyDiscoveryCommand(command);
}

/** Allow mkdir only for .plans/ directory paths. */
function isMkdirPlans(command: string): boolean {
  return /^\s*mkdir\s+(-p\s+)?\.plans(\/|\\|\s|$)/.test(command);
}

/**
 * Liberal fallback for opencode-style planning: permit commands that look like
 * read-only discovery even when the executable is not in the shared allowlist.
 * Mutating commands and redirects remain blocked. Command substitution is
 * allowed here because plan-mode should be an ergonomic guardrail, not a strict
 * shell sandbox; common read-only probes use `$([ ... ] && echo yes || echo no)`.
 */
function isReadOnlyDiscoveryCommand(command: string): boolean {
  const segments = parseCommandSegments(command);
  if (segments.length === 0) return false;

  return segments.every((segment) => {
    if (segment.hasRedirect) return false;
    if (DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(segment.command))) return false;
    return isReadOnlyDiscoverySegment(segment.command);
  });
}

function isReadOnlyDiscoverySegment(command: string): boolean {
  const words = command.trim().split(/\s+/);
  if (words.length === 0) return false;
  if (words[0] === 'true' || words[0] === 'false') return true;
  if (words[0] === '[' || words[0] === 'test') return true;
  if (words.some((word) => word === '--help' || word === '-h' || word === '--version')) return true;

  const readOnlySubcommands = new Set([
    'describe',
    'get',
    'info',
    'inspect',
    'list',
    'ls',
    'search',
    'show',
    'status',
    'view',
    'whoami',
  ]);
  return words.slice(1).some((word) => readOnlySubcommands.has(word.toLowerCase()));
}

/**
 * Check if a file path is inside the .plans/ directory.
 *
 * Accepts both relative (.plans/foo) and absolute paths containing .plans/.
 */
export function isPlanPath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  return /(?:^|\/)?\.plans\//.test(normalized);
}

// Plan name / task id helpers (`toKebabCase`, `nextTaskId`) now live in
// `@dreki-gg/taskman`.
