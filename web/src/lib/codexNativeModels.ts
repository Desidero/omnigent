import type { NativeModelOption } from "./types";

/** Catalog prefixes a gateway model id carries, mirroring the server's fold. */
const CATALOG_PREFIXES = ["databricks-", "system.ai."] as const;

/**
 * Fold a model id to the spelling Codex row ids compare in.
 *
 * Comparison only, never a value to send anywhere: Codex spells versions with
 * dots (``gpt-5.6-luna``) where the catalog spells them with dashes
 * (``databricks-gpt-5-6-luna``), and Codex's bundled rows carry its own
 * spelling in both ``id`` and ``model``. Mirrors the server's
 * ``comparable_model_id``.
 */
function comparableModelId(model: string | null | undefined): string {
  // Null-safe: a picker row may carry a null ``model`` (cursor rows have
  // only ``id`` + ``displayName``), and folding it must not throw. An empty
  // fold never equals a real (non-empty) target, so it simply never matches.
  const raw = model?.trim();
  if (!raw) return "";
  let bare = raw.toLowerCase();
  if (bare.endsWith("[1m]")) bare = bare.slice(0, -"[1m]".length);
  for (const prefix of CATALOG_PREFIXES) {
    if (bare.startsWith(prefix)) {
      bare = bare.slice(prefix.length);
      break;
    }
  }
  return bare.replaceAll(".", "-");
}

/** Claude Code's family aliases, mirroring the server's ``CLAUDE_MODEL_ALIASES``. */
const CLAUDE_FAMILY_ALIASES: readonly string[] = ["fable", "opus", "sonnet", "haiku"];

/** The Claude family a model id or alias names, e.g. "opus", or null. */
function claudeFamily(spelling: string): string | null {
  const segments = new Set(comparableModelId(spelling).split(/[^a-z0-9]+/));
  return CLAUDE_FAMILY_ALIASES.find((alias) => segments.has(alias)) ?? null;
}

/** Natural version order (`4-8` < `5`), mirroring the server's ``_model_version_key``. */
function compareModelVersions(left: string, right: string): number {
  const parts = (spelling: string) =>
    comparableModelId(spelling)
      .split(/(\d+)/)
      .filter(Boolean)
      .map((part) => (/^\d+$/.test(part) ? Number(part) : part));
  const leftParts = parts(left);
  const rightParts = parts(right);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
    const a = leftParts[index];
    const b = rightParts[index];
    if (a === b) continue;
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    // Numbers rank above text, as in the server's tuple key.
    if (typeof a !== typeof b) return typeof a === "number" ? 1 : -1;
    return a < b ? -1 : 1;
  }
  return 0;
}

/**
 * The row a bare Claude family alias ("opus") names on a catalog of served ids.
 *
 * Mirrors the server's ``catalog_row_for_alias``: the family's default row,
 * else its newest version, preferring the plain spelling over its `[1m]` sibling.
 */
export function claudeAliasOption(
  options: readonly NativeModelOption[],
  alias: string,
): NativeModelOption | null {
  const family = alias.toLowerCase();
  if (!CLAUDE_FAMILY_ALIASES.includes(family)) return null;
  const members = options.filter((option) => {
    const spelling = option.model ?? option.id;
    return spelling != null && claudeFamily(spelling) === family;
  });
  const preferred = members.find((option) => option.isDefault === true);
  if (preferred !== undefined) return preferred;
  const spelling = (option: NativeModelOption) => option.model ?? option.id;
  return members.reduce<NativeModelOption | null>((best, option) => {
    if (best === null) return option;
    const order = compareModelVersions(spelling(option), spelling(best));
    const plainOverLongContext =
      order === 0 &&
      spelling(best).toLowerCase().endsWith("[1m]") &&
      !spelling(option).toLowerCase().endsWith("[1m]");
    return order > 0 || plainOverLongContext ? option : best;
  }, null);
}

/**
 * Find a native picker option by its UI alias or provider-facing model id.
 *
 * Exact matches win, followed by prefix/dot aliases. A bare Claude family
 * alias then names its family's row on a catalog of served ids. Finally, a
 * unique three-part namesake across the system.ai boundary matches, mirroring
 * the runner's ``qualified_codex_namesake``; ambiguous namesakes do not match.
 *
 * @param options - Native model options from the session snapshot.
 * @param model - Candidate model id, e.g. ``"gpt-5.5"``.
 * @returns The matching option, or ``null`` when unknown.
 */
export function findNativeModelOption(
  options: readonly NativeModelOption[],
  model: string | null | undefined,
): NativeModelOption | null {
  const raw = model?.trim();
  if (!raw) return null;
  const exact = options.find((option) => option.id === raw || option.model === raw);
  if (exact !== undefined) return exact;
  const managed = managedModelOption(options, raw);
  if (managed !== null) return managed;
  const target = comparableModelId(raw);
  const folded = target
    ? options.find(
        (option) =>
          (option.id != null && comparableModelId(option.id) === target) ||
          (option.model != null && comparableModelId(option.model) === target),
      )
    : undefined;
  if (folded !== undefined) return folded;

  const pickParts = raw.split(".");
  if (pickParts.length !== 3 || pickParts.some((part) => !part.trim())) {
    return claudeAliasOption(options, raw);
  }
  const pickIsSystem = raw.startsWith("system.ai.");
  let namesake: NativeModelOption | null = null;
  for (const option of options) {
    const matches = [option.id, option.model].some((value) => {
      if (typeof value !== "string") return false;
      const parts = value.split(".");
      return (
        parts.length === 3 &&
        parts.every((part) => part.trim()) &&
        parts[2] === pickParts[2] &&
        value.startsWith("system.ai.") !== pickIsSystem
      );
    });
    if (matches) {
      if (namesake !== null) return null;
      namesake = option;
    }
  }
  return namesake;
}

/** The ``system.ai.`` model a provider-qualified id names, e.g. ``"system.ai.gemini-4-neon"``. */
function managedModelPart(model: string | null | undefined): string | null {
  const slash = model?.indexOf("/") ?? -1;
  const part = model && slash > 0 ? model.slice(slash + 1) : "";
  return part.startsWith("system.ai.") ? part : null;
}

/**
 * The row naming the same ``system.ai.`` model under another provider.
 *
 * Pi qualifies each model with a provider (``omnigent-mlflow/system.ai.x``), and
 * a sandbox's own Pi can serve the same model under another provider name
 * (``databricks-gemini/system.ai.x``). Only ids of that shape match.
 */
function managedModelOption(
  options: readonly NativeModelOption[],
  model: string,
): NativeModelOption | null {
  const target = managedModelPart(model);
  if (target === null) return null;
  return (
    options.find(
      (option) =>
        managedModelPart(option.id) === target || managedModelPart(option.model) === target,
    ) ?? null
  );
}

/**
 * Whether a sticky model id is one Codex advertised for this session.
 *
 * @param options - Codex model options from the session snapshot.
 * @param model - Candidate model id.
 * @returns True only when the candidate matches a Codex-returned option.
 */
export function isCodexNativeModel(
  options: readonly NativeModelOption[],
  model: string | null | undefined,
): boolean {
  return findNativeModelOption(options, model) !== null;
}

/**
 * Effort levels for the currently selected Codex model.
 *
 * Codex's ``isDefault`` is a static property of its bundled catalog, not the
 * model a session launched with, so it cannot stand in for an unresolved
 * model — it would offer levels the running model rejects. An unknown model
 * yields no levels and the caller hides the picker until the model resolves.
 *
 * @param options - Codex model options from the session snapshot.
 * @param currentModel - Active override or bound model id.
 * @returns Model-specific effort values from Codex ``model/list``.
 */
export function codexEffortLevelsForModel(
  options: readonly NativeModelOption[],
  currentModel: string | null | undefined,
): readonly string[] {
  const selected = findNativeModelOption(options, currentModel);
  if (selected === null) return [];
  const efforts = selected.supportedReasoningEfforts ?? [];
  return Array.from(
    new Set(
      efforts
        .map((option) => option.reasoningEffort)
        .filter((effort): effort is string => typeof effort === "string" && effort.length > 0),
    ),
  );
}
