// Project settings dialog: edits the stored defaults (`config`) the new-session
// composer prefills (host, workspace, agent, worktree and base branch, a model
// and effort for native harnesses, and the account — a host `providers:` entry —
// new sessions run on), shown with the project's last start applied.

import { ChevronDownIcon, PlugIcon } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { ComposerAgentIcon } from "@/components/ComposerAgentIcon";
import { LabelEditor, type LabelEditorHandle } from "@/components/LabelEditor";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { FactoryOptInField } from "@/projectHome/FactoryOptInField";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { McpRegistryPicker } from "@/components/McpRegistry";
import { useMcpRegistryCatalog } from "@/hooks/useMcpRegistry";
import { nativeEffortOptions } from "@/components/HarnessConfigControls";
import { useProjectConfig, useUpdateProjectConfig } from "@/hooks/useConversations";
import { useAvailableAgents } from "@/hooks/useAvailableAgents";
import { useHostModelOptions, useHosts } from "@/hooks/useHosts";
import { useHostProviders } from "@/hooks/useHostProviders";
import { selectableSessionAgents } from "@/lib/agentGrouping";
import { isFeatureEnabled, sandboxOptionLabel } from "@/lib/capabilities";
import { useServerInfo } from "@/lib/CapabilitiesContext";
import { readAlwaysUseWorktree } from "@/lib/worktreeDefaultPreferences";
import { SANDBOX_HOST_CHOICE } from "@/lib/hostPreferences";
import { CLAUDE_NATIVE_MODELS } from "@/lib/claudeNativeModels";
import { findNativeModelOption } from "@/lib/codexNativeModels";
import { normalizeEffortLabel } from "@/lib/composerModelLabel";
import {
  factoryRuntimeConfigChanged,
  factoryRuntimeConfigIssue,
  type FactoryRuntimeConfigIssue,
} from "@/lib/factoryRuntimeConfig";
import {
  isNativeCodingAgent,
  nativeAgentHasCapability,
  nativeCodingAgentForAvailableAgent,
} from "@/lib/nativeCodingAgents";
import type { ProjectConfig } from "@/lib/projectsApi";
import {
  clearProjectLaunchDefaults,
  projectConfigWithLaunch,
  readProjectLaunchDefaults,
} from "@/lib/projectLaunchPreferences";
import { shouldGuardDialogDismiss } from "@/lib/dialogDismissGuard";
import { labelRecordFromUnknown, labelsEqual } from "@/lib/sessionLabels";
import { AgentHarnessPicker } from "./NewChatDialog";
import { projectMcpServices } from "./projectPrefill";
import { WorkspacePickerDialog } from "./WorkspacePickerDialog";

/** Select sentinel for "no default" — Radix Select can't hold an empty value. */
const NONE = "__none__";

/** A labeled row: label + optional hint on the left, the control on the right. */
function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
      <label htmlFor={htmlFor} className="flex flex-col pt-1.5">
        <span className="font-medium text-ui">{label}</span>
        {hint && <span className="text-muted-foreground text-sm">{hint}</span>}
      </label>
      <div className="sm:w-64">{children}</div>
    </div>
  );
}

/** Trim a text input to `undefined` when blank, so an empty field stores no
 *  default (an unset key) rather than an empty string. */
function trimOrUndef(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed === "" ? undefined : trimmed;
}

export function ProjectSettingsDialog({
  open,
  onOpenChange,
  projectId,
  projectName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** First-class project id, or `null` for a label-only folder (promoted on
   *  save — a row is created under `projectName` so its config can be stored). */
  projectId: string | null;
  projectName: string;
}) {
  // A label-only folder has no row to read; its config starts empty and the
  // save promotes it. Fetch only runs for a first-class project.
  const { data: stored, isLoading, isError } = useProjectConfig(open ? projectId : null);
  // A failed config GET for a first-class project must NOT be treated as "no
  // config" — saving the resulting blank draft would send `{}` and wipe the
  // project's stored defaults. Block Save (and surface the error) until the
  // fetch succeeds. A label-only folder (no id) has nothing to load, so it's
  // never in this state.
  const loadFailed = projectId !== null && isError;
  // The project's last start fills the fields, as it does the composer, until
  // the stored settings are edited after it; saving makes it the stored settings.
  const launch = useMemo(
    () =>
      open && projectId !== null && stored !== undefined
        ? readProjectLaunchDefaults(projectId, stored)
        : null,
    [open, projectId, stored],
  );
  const updateConfig = useUpdateProjectConfig();
  const hosts = useHosts();
  // Pin the stored default agent into discovery so an already-configured
  // session-scoped agent (archived / paginated out of the scan) still
  // resolves here — matching what the composer's prefill will see.
  const { data: agents, isPlaceholderData: agentsArePlaceholder } = useAvailableAgents({
    pinnedAgentIds: [stored?.agent_id, launch?.agentId].filter((id): id is string => id != null),
  });
  const info = useServerInfo();
  // Sandbox is only a real default when the server can provision managed
  // sandbox hosts — mirror the composer's gate so we don't offer a target that
  // can only fail on create.
  const managedSandboxesEnabled = info !== "loading" && info.managed_sandboxes_enabled;
  const sandboxProvider = info !== "loading" ? info.sandbox_provider : null;
  // Offered only where the composer offers MCP services: a server with a registry.
  const mcpEnabled = info !== "loading" && !!info.enabled_connections?.includes("mcp");
  const mcpCatalog = useMcpRegistryCatalog(open && mcpEnabled);

  // Draft fields. Seeded from the stored config each time the dialog opens (or
  // the fetched config arrives); local until saved.
  const [hostId, setHostId] = useState<string>(NONE);
  const [workspace, setWorkspace] = useState("");
  const [workspaceHostId, setWorkspaceHostId] = useState<string | null>(null);
  // Worktree default for the project. The toggle seeds from the project's
  // stored value when set, else from the user-global "always use a worktree"
  // default (Settings › Git). On save it stays "inherit" (stores nothing) while
  // it matches the global default, and stores an explicit true/false only to
  // override it — so a project can force a worktree on or opt out of a global on.
  const [useWorktree, setUseWorktree] = useState(false);
  // Base branch a new worktree forks from; blank stores no default (falls
  // through to the user-global default in Settings › Git). Only meaningful
  // alongside the worktree default, but kept independent so it survives toggling.
  const [baseBranch, setBaseBranch] = useState("");
  const [agentId, setAgentId] = useState<string | null>(null);
  // Default model for new sessions, only meaningful when the default agent is
  // a native harness with a model choice; NONE stores no default (unset key).
  const [model, setModel] = useState<string>(NONE);
  // Default reasoning effort, offered alongside the model for harnesses with an
  // effort ladder; NONE stores no default (unset key).
  const [effort, setEffort] = useState<string>(NONE);
  // Default account (provider name); NONE runs on the host's default.
  const [provider, setProvider] = useState<string>(NONE);
  // Labels stamped on sessions created in the project; empty stores no key.
  const [labels, setLabels] = useState<Record<string, string>>({});
  const labelEditorRef = useRef<LabelEditorHandle>(null);
  // "Add" in the editor only changes the draft, so closing with unsaved label
  // changes is caught once and warned about; Cancel or a second close discards.
  const labelsDirty = !labelsEqual(labels, labelRecordFromUnknown(stored?.labels));
  const [discardWarned, setDiscardWarned] = useState(false);
  const onDialogOpenChange = (next: boolean) => {
    if (!next && labelsDirty && !discardWarned) {
      setDiscardWarned(true);
      return;
    }
    onOpenChange(next);
  };
  const [workspaceOpen, setWorkspaceOpen] = useState(false);
  const [factoryStatus, setFactoryStatus] = useState<{
    projectId: string;
    enabled: boolean;
  } | null>(null);
  const [runtimeIssue, setRuntimeIssue] = useState<FactoryRuntimeConfigIssue | null>(null);
  const [factoryPending, setFactoryPending] = useState(false);
  const [placementChanged, setPlacementChanged] = useState(false);
  // Default MCP registry services; empty stores no default (the user's last picks).
  const [mcpServices, setMcpServices] = useState<string[]>([]);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpAuthorizing, setMcpAuthorizing] = useState(false);
  const reportFactoryEnabled = useCallback(
    (enabled: boolean) => {
      if (projectId !== null) setFactoryStatus({ projectId, enabled });
    },
    [projectId],
  );
  const storedFactoryEnabled =
    (stored as (ProjectConfig & { factory?: { enabled?: unknown } }) | undefined)?.factory
      ?.enabled === true;
  const factoryEnabled =
    isFeatureEnabled(info, "factory") &&
    (factoryStatus?.projectId === projectId ? factoryStatus.enabled : storedFactoryEnabled);

  // The agent picker and the host Select portal their dropdowns OUTSIDE
  // DialogContent, so their dismiss (pick an option / click the body while
  // open) can bubble up as an outside-interaction and close the whole modal.
  // Track open dropdowns + a grace window and swallow only those dismisses —
  // real backdrop clicks and Escape still close. (Mirrors the scheduled-task
  // dialog, whose guard helper we reuse.) Making the picker's dropdown modal is
  // what lets it scroll inside the Dialog's scroll-lock; this guard is the
  // trade-off that keeps that modal dropdown from closing the settings dialog.
  const dropdownOpenCountRef = useRef(0);
  const dropdownClosedAtRef = useRef(0);
  const onDropdownOpenChange = (isOpen: boolean) => {
    if (isOpen) {
      dropdownOpenCountRef.current += 1;
    } else {
      dropdownOpenCountRef.current = Math.max(0, dropdownOpenCountRef.current - 1);
      dropdownClosedAtRef.current = Date.now();
    }
  };
  const guardDialogDismiss = (event: {
    target: EventTarget | null;
    preventDefault: () => void;
  }) => {
    if (workspaceOpen) {
      event.preventDefault();
      return;
    }
    if (
      shouldGuardDialogDismiss(event.target, {
        selectOpen: dropdownOpenCountRef.current > 0,
        msSinceSelectClose: Date.now() - dropdownClosedAtRef.current,
      })
    ) {
      event.preventDefault();
    }
  };

  useEffect(() => {
    if (!open) return;
    // Don't seed a blank draft from a failed load — Save is blocked anyway, and
    // clobbering the fields would risk sending `{}` if the guard ever regressed.
    if (loadFailed) return;
    const c: ProjectConfig = projectConfigWithLaunch(stored ?? {}, launch);
    setHostId(c.host_type === "managed" ? SANDBOX_HOST_CHOICE : (c.host_id ?? NONE));
    setWorkspace(c.workspace ?? "");
    setWorkspaceHostId(c.workspace ? (c.host_id ?? null) : null);
    setUseWorktree(c.use_worktree ?? readAlwaysUseWorktree());
    setBaseBranch(c.base_branch ?? "");
    setMcpServices(projectMcpServices(c.mcp_services) ?? []);
    setAgentId(c.agent_id ?? null);
    setModel(c.model ?? NONE);
    // The server stores config untyped, so ignore a malformed effort.
    setEffort(typeof c.effort === "string" && c.effort ? c.effort : NONE);
    setProvider(c.provider ?? NONE);
    setLabels(labelRecordFromUnknown(c.labels));
    setDiscardWarned(false);
    setWorkspaceOpen(false);
    setRuntimeIssue(null);
    setPlacementChanged(false);
  }, [open, stored, loadFailed, launch]);

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    // Guard against submitting a blank draft seeded from a failed load, which
    // the server would read as "clear the stored defaults".
    if (loadFailed) return;
    // A label typed into the add row but not yet added is saved too; an
    // invalid one blocks Save and shows its inline message.
    const pendingLabel = labelEditorRef.current?.takePendingLabel() ?? { status: "none" };
    if (pendingLabel.status === "invalid") return;
    const labelsToSave =
      pendingLabel.status === "valid"
        ? { ...labels, [pendingLabel.key]: pendingLabel.value }
        : labels;
    if (labelsToSave !== labels) setLabels(labelsToSave);
    // A last-start agent that no longer exists saves as the stored agent, even
    // before the fallback effect below has re-rendered the field.
    const savedAgentId = launchAgentGone ? (stored?.agent_id ?? null) : agentId;
    // Preserve keys owned by other dialogs and replace only this form's fields,
    // starting from what the fields were filled in with when saving that agent,
    // so an agent still resolving keeps its own model and effort (agentUnresolved).
    const seeded = projectConfigWithLaunch(stored ?? {}, launch);
    const config: ProjectConfig = {
      ...(savedAgentId === (seeded.agent_id ?? null) ? seeded : (stored ?? {})),
    };
    if (!placementChanged) {
      if (seeded.host_type !== undefined) config.host_type = seeded.host_type;
      else delete config.host_type;
      if (seeded.host_id !== undefined) config.host_id = seeded.host_id;
      else delete config.host_id;
      if (seeded.workspace !== undefined) config.workspace = seeded.workspace;
      else delete config.workspace;
    } else {
      if (hostId !== NONE) config.host_id = hostId;
      else delete config.host_id;
      if (hostId !== SANDBOX_HOST_CHOICE) delete config.host_type;
      // A workspace is host-relative and only meaningful with a concrete host —
      // don't persist a stale path from a since-cleared host, and drop it for the
      // sandbox (a sandbox create provisions its own workspace and ignores this).
      const ws =
        hostId !== NONE && hostId !== SANDBOX_HOST_CHOICE ? trimOrUndef(workspace) : undefined;
      if (ws) config.workspace = ws;
      else delete config.workspace;
    }
    if (savedAgentId) config.agent_id = savedAgentId;
    else delete config.agent_id;
    // Store the worktree choice only when it overrides the user-global default;
    // while it matches, leave the key unset so the project keeps inheriting
    // (and an all-default dialog still clears to {}).
    if (useWorktree !== readAlwaysUseWorktree()) config.use_worktree = useWorktree;
    else delete config.use_worktree;
    // A base branch only forks a worktree, so it's only meaningful when the
    // worktree default is on — drop it otherwise so it can't linger as a stale,
    // invisible default after the toggle is turned off.
    const base = useWorktree ? trimOrUndef(baseBranch) : undefined;
    if (base) config.base_branch = base;
    else delete config.base_branch;
    // Without a registry the field is hidden, so a saved list stays as it was.
    if (mcpEnabled) {
      if (mcpServices.length > 0) config.mcp_services = mcpServices;
      else delete config.mcp_services;
    }
    // A model default is only meaningful for an agent whose harness takes a
    // model override — drop it otherwise so a stale alias can't linger after
    // the default agent changes to one without a model choice. While the
    // stored default agent hasn't resolved from discovery yet, its capability
    // is unknowable — keep the stored model (already in the spread) so an
    // unrelated save during that window can't silently delete a valid default.
    const agentUnresolved = agentId != null && selectedAgent === null;
    if (supportsModelDefault && model !== NONE) config.model = model;
    else if (!agentUnresolved) delete config.model;
    if (supportsEffortDefault && effortValue !== NONE) config.effort = effortValue;
    else if (!agentUnresolved) delete config.effort;
    // A sandbox brings its own credentials, so a host account can't apply.
    if (provider !== NONE && hostId !== SANDBOX_HOST_CHOICE) config.provider = provider;
    else delete config.provider;
    if (Object.keys(labelsToSave).length > 0) config.labels = labelsToSave;
    else delete config.labels;

    const runtimeChanged = factoryRuntimeConfigChanged(stored ?? {}, config);
    const workspaceChangedHosts =
      factoryEnabled &&
      runtimeChanged &&
      config.workspace !== undefined &&
      workspaceHostId !== config.host_id;
    const runtimeConfig = workspaceChangedHosts ? { ...config, workspace: undefined } : config;
    const issue =
      factoryEnabled && runtimeChanged ? factoryRuntimeConfigIssue(runtimeConfig) : null;
    if (workspaceChangedHosts) {
      setWorkspace("");
      setWorkspaceHostId(null);
    }
    setRuntimeIssue(issue);
    if (issue) return;

    updateConfig.mutate(
      { id: projectId, name: projectName, config },
      {
        onSuccess: () => {
          // The saved settings replace the last start, even when they match the
          // settings it was recorded against.
          if (projectId !== null) clearProjectLaunchDefaults(projectId);
          onOpenChange(false);
        },
      },
    );
  };

  // Offer only online hosts (an offline host can only fail on create), plus the
  // sandbox when the server supports it. If the project's stored host is no
  // longer online, keep it as a labeled fallback item so opening + saving the
  // dialog doesn't silently drop the saved default.
  const onlineHosts = (hosts.data ?? []).filter((h) => h.status === "online");
  const storedHostMissing =
    hostId !== NONE &&
    hostId !== SANDBOX_HOST_CHOICE &&
    !onlineHosts.some((h) => h.host_id === hostId);
  // The filesystem browser needs a concrete, online host to list against — so
  // it's only offered when a real host is the default (not sandbox / no-default
  // / an offline stored host). Otherwise the field is a plain path input.
  const browsableHostId =
    hostId !== NONE && hostId !== SANDBOX_HOST_CHOICE && !storedHostMissing ? hostId : null;

  // Agent picker groups, mirroring the composer's split (native harness CLIs vs
  // SDK / bundle agents). The picker takes both lists and a selection.
  // Same resolver as the composer's picker (selectableSessionAgents): the two
  // surfaces must offer the SAME set, or a project could pin a default the
  // composer refuses to show — and then silently substitutes another for.
  const agentList = useMemo(() => selectableSessionAgents(agents ?? []), [agents]);
  const harnessEntries = useMemo(() => agentList.filter(isNativeCodingAgent), [agentList]);
  const agentEntries = useMemo(() => agentList.filter((a) => !isNativeCodingAgent(a)), [agentList]);
  const selectedAgent = agentList.find((a) => a.id === agentId) ?? null;
  const agentLabel = selectedAgent ? selectedAgent.display_name : "No default";
  // Like the composer, fall back to the stored agent when the last start's agent
  // no longer exists, while the field still holds it.
  const launchAgentGone =
    launch?.agentId != null &&
    agentId === launch.agentId &&
    agents !== undefined &&
    !agentsArePlaceholder &&
    selectedAgent === null;
  useEffect(() => {
    if (!launchAgentGone) return;
    setAgentId(stored?.agent_id ?? null);
    setModel(stored?.model ?? NONE);
    setEffort(typeof stored?.effort === "string" && stored.effort ? stored.effort : NONE);
  }, [launchAgentGone, stored]);
  // Model default is offered for harnesses whose create call carries a model
  // override — the declared modelPicker capability, plus Codex, whose picker
  // is host-resolved rather than capability-flagged (mirrors the composer's
  // model_override gate in NewChatDialog).
  const selectedNativeSpec = nativeCodingAgentForAvailableAgent(selectedAgent);
  const harnessTakesModel =
    nativeAgentHasCapability(selectedAgent, "modelPicker") ||
    selectedNativeSpec?.harness === "codex-native";
  // Live host-resolved model options. The project's default host when set,
  // else the first online host (the composer's auto-pick) — without the
  // fallback a Codex project (no static catalog) could never populate the
  // picker unless a host default was also stored.
  const modelCatalogHostId = browsableHostId ?? onlineHosts[0]?.host_id ?? null;
  const { data: hostModelOptions } = useHostModelOptions(
    modelCatalogHostId,
    selectedNativeSpec?.harness ?? "",
    harnessTakesModel && modelCatalogHostId !== null,
  );
  const modelOptions = useMemo(() => {
    const live = (hostModelOptions ?? []).map((o) => ({
      id: o.id,
      label: o.displayName ?? o.id,
    }));
    if (live.length > 0) return live;
    return selectedNativeSpec?.harness === "claude-native"
      ? CLAUDE_NATIVE_MODELS.map((m) => ({ id: m.id, label: m.label }))
      : [];
  }, [hostModelOptions, selectedNativeSpec]);
  // Keep a stored model the current options don't list as a labeled fallback
  // item, so opening + saving the dialog doesn't silently drop the default.
  const storedModelMissing = model !== NONE && !modelOptions.some((m) => m.id === model);
  // With no catalog resolved and nothing stored, the select could only offer
  // "No default" — an action it can't perform. Degrade honestly (documented
  // catalog gap for host-resolved harnesses): disable it and say why, rather
  // than hide the field the harness legitimately supports.
  const modelPickerEmpty = modelOptions.length === 0 && model === NONE;
  // Offer the control only for a model-taking harness; when it can only render
  // "No default" it stays visible but disabled with an explanatory hint.
  const supportsModelDefault = harnessTakesModel;
  // Mirror the composer's effort ladder (Codex varies per model).
  const effortLadder = (pinnedModel: string) =>
    nativeEffortOptions(
      selectedNativeSpec?.harness,
      hostModelOptions ?? [],
      pinnedModel === NONE ? null : pinnedModel,
    );
  // Codex ladders are known only once the catalog resolves the model; until then
  // keep the stored level.
  const effortLadderKnown = (pinnedModel: string) => {
    if (selectedNativeSpec?.harness !== "codex-native") return true;
    const options = hostModelOptions ?? [];
    const target = pinnedModel === NONE ? options.find((m) => m.isDefault)?.id : pinnedModel;
    return findNativeModelOption(options, target) !== null;
  };
  const effortOptions = supportsModelDefault ? effortLadder(model) : null;
  const supportsEffortDefault = effortOptions !== null;
  const effortInLadder = (options: typeof effortOptions, level: string) =>
    (options ?? []).some((e) => e.value === level);
  // A stored level a known ladder lacks would never apply, so show and save no default.
  const effortValue =
    effort !== NONE && effortLadderKnown(model) && !effortInLadder(effortOptions, effort)
      ? NONE
      : effort;
  const effortDropped = effort !== NONE && effortValue === NONE;
  const storedEffortMissing = effortValue !== NONE && !effortInLadder(effortOptions, effortValue);
  const effortPickerEmpty = (effortOptions ?? []).length === 0 && effortValue === NONE;
  const selectModel = (next: string) => {
    setModel(next);
    // Keep only the shown level, and only if the new model's ladder can run it.
    const dropEffort =
      effortValue === NONE ||
      (effortLadderKnown(next) && !effortInLadder(effortLadder(next), effortValue));
    if (dropEffort) setEffort(NONE);
  };
  // Accounts are listed per host and harness; with no host default, list the
  // first online host's, like the model catalog above.
  const accountHarness = selectedNativeSpec?.harness ?? selectedAgent?.harness ?? null;
  const accountHostId = hostId === SANDBOX_HOST_CHOICE ? null : modelCatalogHostId;
  const accountHost = onlineHosts.find((h) => h.host_id === accountHostId) ?? null;
  const { data: accountOptions = [] } = useHostProviders(accountHostId, accountHarness);
  // Keep unlisted accounts (the stored one included, so it is an option before
  // the draft seeds to it) as labeled items so saving can't drop them.
  const unlistedProviders = [
    ...new Set([stored?.provider, provider].filter((p): p is string => !!p && p !== NONE)),
  ].filter((name) => !accountOptions.some((p) => p.name === name));
  const accountHint =
    hostId === SANDBOX_HOST_CHOICE
      ? "Sandbox sessions use the sandbox's own credentials"
      : accountHost === null || accountHarness === null
        ? "Pick a host and an agent to list their accounts"
        : `Account new sessions run on (as listed on ${accountHost.name}); falls back to the host default where unavailable`;
  // The host the agent picker's readiness badges check against (its config
  // hints show whether a harness is set up there). Null when no concrete host.
  const warningHost = onlineHosts.find((h) => h.host_id === browsableHostId) ?? null;

  return (
    <Dialog open={open} onOpenChange={onDialogOpenChange}>
      <DialogContent
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[85dvh] flex-col sm:max-w-lg"
        // Keep a nested dropdown's dismiss (pick an option, or click the modal
        // body while it's open) from closing the whole Dialog. See
        // `guardDialogDismiss`; real backdrop clicks and Escape still close.
        onPointerDownOutside={guardDialogDismiss}
        onInteractOutside={guardDialogDismiss}
      >
        <DialogHeader>
          <DialogTitle>Project settings</DialogTitle>
          <DialogDescription>
            Defaults for new sessions in <span className="font-medium">{projectName}</span>. Each is
            a starting point you can change per session; leave a field blank for no default.
          </DialogDescription>
          {launch !== null && (
            <p className="text-muted-foreground text-sm" data-testid="project-settings-last-start">
              Filled in from the last session you started in {projectName}.
            </p>
          )}
        </DialogHeader>
        <form
          id="project-settings-form"
          onSubmit={onSubmit}
          className="-mx-1 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-1"
        >
          <Field label="Host" hint="Where new sessions run by default">
            <Select
              value={hostId}
              onValueChange={(nextHostId) => {
                if (nextHostId !== hostId && factoryEnabled) {
                  setWorkspace("");
                  setWorkspaceHostId(null);
                }
                setHostId(nextHostId);
                setPlacementChanged(true);
                setRuntimeIssue(null);
              }}
              onOpenChange={onDropdownOpenChange}
              disabled={isLoading}
            >
              <SelectTrigger className="w-full" data-testid="project-settings-host">
                <SelectValue placeholder="No default" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>No default</SelectItem>
                {managedSandboxesEnabled && (
                  <SelectItem value={SANDBOX_HOST_CHOICE}>
                    {sandboxOptionLabel(sandboxProvider)}
                  </SelectItem>
                )}
                {onlineHosts.map((h) => (
                  <SelectItem key={h.host_id} value={h.host_id}>
                    {h.name}
                  </SelectItem>
                ))}
                {storedHostMissing && (
                  <SelectItem value={hostId}>
                    {stored?.host_id === hostId ? `${hostId} (unavailable)` : hostId}
                  </SelectItem>
                )}
              </SelectContent>
            </Select>
            {runtimeIssue?.field === "host" && (
              <p className="mt-1.5 text-destructive text-sm" role="alert">
                {runtimeIssue.message}
              </p>
            )}
          </Field>

          <Field
            label="Working directory"
            hint={
              hostId === NONE
                ? "Pick a host first"
                : browsableHostId
                  ? "Browse the host or type a path"
                  : "Absolute path on the host"
            }
            htmlFor="project-settings-workspace"
          >
            {hostId === NONE ? (
              // Mirror the new-session composer: the working directory can only
              // be chosen once a host is selected (the file browser lists
              // against a concrete host, and a path is host-relative anyway).
              <p
                className="rounded-md border border-dashed px-3 py-2 text-muted-foreground text-ui"
                data-testid="project-settings-workspace"
              >
                Pick a host first
              </p>
            ) : browsableHostId ? (
              // Browsing uses the shared full-screen picker; navigation is
              // provisional until the user confirms a folder.
              <div
                className="relative flex flex-col gap-1.5"
                data-testid="project-settings-workspace"
              >
                <button
                  type="button"
                  onClick={() => setWorkspaceOpen(true)}
                  aria-expanded={workspaceOpen}
                  disabled={isLoading}
                  className="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-ui outline-none disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span className={workspace ? "truncate" : "truncate text-muted-foreground"}>
                    {workspace || "Browse…"}
                  </span>
                  <ChevronDownIcon
                    className={`size-4 shrink-0 opacity-50 transition-transform ${
                      workspaceOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>
                <WorkspacePickerDialog
                  open={workspaceOpen}
                  onOpenChange={setWorkspaceOpen}
                  hostId={browsableHostId}
                  initialPath={workspace}
                  onConfirm={(path) => {
                    setWorkspace(path);
                    setWorkspaceHostId(hostId);
                    setPlacementChanged(true);
                    setRuntimeIssue(null);
                  }}
                />
              </div>
            ) : (
              // A host is picked but not browsable (sandbox / offline stored
              // host) — fall back to typing an absolute path.
              <input
                id="project-settings-workspace"
                data-testid="project-settings-workspace"
                className="w-full rounded-md border bg-transparent px-3 py-2 text-ui outline-none disabled:cursor-not-allowed disabled:opacity-50"
                placeholder="/path/to/repo"
                value={workspace}
                onChange={(e) => {
                  setWorkspace(e.target.value);
                  setWorkspaceHostId(hostId);
                  setPlacementChanged(true);
                  setRuntimeIssue(null);
                }}
                disabled={isLoading}
              />
            )}
            {runtimeIssue?.field === "workspace" && (
              <p className="mt-1.5 text-destructive text-sm" role="alert">
                {runtimeIssue.message}
              </p>
            )}
          </Field>

          <Field
            label="Random worktree"
            hint="Start each new session in a fresh randomly-named git worktree (vs. directly in the workspace). Overrides the global default in Settings › Git."
          >
            <div className="flex sm:justify-end">
              <Switch
                data-testid="project-settings-worktree"
                checked={useWorktree}
                onCheckedChange={setUseWorktree}
                disabled={isLoading}
              />
            </div>
          </Field>

          {useWorktree && (
            <Field
              label="Base branch"
              hint="Branch new worktrees fork from; blank uses the current branch"
              htmlFor="project-settings-base-branch"
            >
              <input
                id="project-settings-base-branch"
                data-testid="project-settings-base-branch"
                className="w-full rounded-md border bg-transparent px-3 py-2 text-ui outline-none disabled:cursor-not-allowed disabled:opacity-50"
                placeholder="e.g. main"
                value={baseBranch}
                onChange={(e) => setBaseBranch(e.target.value)}
                disabled={isLoading}
              />
            </Field>
          )}

          <Field label="Agent" hint="Default agent / harness for new sessions">
            <div className="flex flex-col items-end gap-1" data-testid="project-settings-agent">
              <AgentHarnessPicker
                agentEntries={agentEntries}
                harnessEntries={harnessEntries}
                effectiveAgentId={agentId}
                agentLabel={agentLabel}
                hasAgents={agentList.length > 0}
                host={warningHost}
                onSelectAgent={(a) => {
                  // A model default belongs to the picked harness's vocab —
                  // don't carry an alias onto a different agent.
                  if (a.id !== agentId) {
                    setModel(NONE);
                    setEffort(NONE);
                  }
                  setAgentId(a.id);
                }}
                pendingAgent={null}
                pendingAgentId="__unused_pending_agent__"
                onSelectPending={() => {}}
                // No interactive create flow here, so hide the "Create custom
                // agent" action and leave the handler inert.
                onCreateCustomAgent={() => {}}
                allowCreateCustomAgent={false}
                sandboxSelected={hostId === SANDBOX_HOST_CHOICE}
                // Modal so the menu establishes its own scroll context and can
                // scroll inside the Dialog's scroll-lock (a non-modal dropdown
                // portals outside that lock and can't scroll). The dismiss
                // guard on DialogContent keeps this modal dropdown's own close
                // from bubbling up and closing the settings dialog.
                dropdownModal
                onOpenChange={onDropdownOpenChange}
                // Bound the menu height so it scrolls inside the modal instead
                // of running off the bottom; fixed width matches the composer.
                contentClassName="max-h-80 w-80"
                contentAlign="end"
                // Fill the field column and match the sibling <Select> triggers
                // (full width, bordered, h-8) so the control right-aligns with
                // the host / effort dropdowns instead of floating mid-row.
                triggerClassName="h-8 w-full justify-between rounded-md border border-input bg-transparent px-3 text-foreground hover:bg-transparent hover:text-foreground"
                triggerLabelClassName="max-w-none flex-1 text-ui"
                triggerIcon={
                  selectedAgent ? (
                    <span
                      className="flex size-4 shrink-0 items-center justify-center"
                      data-testid="project-settings-agent-icon"
                    >
                      <ComposerAgentIcon agent={selectedAgent} />
                    </span>
                  ) : undefined
                }
              />
              {agentId && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto p-0 text-muted-foreground text-sm hover:bg-transparent"
                  onClick={() => {
                    setAgentId(null);
                    setModel(NONE);
                    setEffort(NONE);
                  }}
                >
                  Clear
                </Button>
              )}
            </div>
          </Field>

          {supportsModelDefault && (
            <Field
              label="Model"
              hint={
                modelPickerEmpty
                  ? "No model catalog available — pick a Host default (or connect a host) to choose from its models"
                  : "Default model for new sessions with this agent"
              }
            >
              <Select
                value={model}
                onValueChange={selectModel}
                onOpenChange={onDropdownOpenChange}
                disabled={isLoading || modelPickerEmpty}
              >
                <SelectTrigger className="w-full" data-testid="project-settings-model">
                  <SelectValue placeholder="No default" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No default</SelectItem>
                  {modelOptions.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.label}
                    </SelectItem>
                  ))}
                  {storedModelMissing && <SelectItem value={model}>{model}</SelectItem>}
                </SelectContent>
              </Select>
            </Field>
          )}

          {supportsEffortDefault && (
            <Field
              label="Effort"
              hint={
                effortDropped
                  ? `The saved effort (${normalizeEffortLabel(effort)}) isn't available for this model; saving clears it.`
                  : effortPickerEmpty
                    ? "Pick a model or connect a host to see effort levels."
                    : "Default reasoning effort for new sessions with this agent"
              }
            >
              <Select
                value={effortValue}
                onValueChange={setEffort}
                onOpenChange={onDropdownOpenChange}
                disabled={isLoading || effortPickerEmpty}
              >
                <SelectTrigger className="w-full" data-testid="project-settings-effort">
                  <SelectValue placeholder="No default" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>No default</SelectItem>
                  {(effortOptions ?? []).map((e) => (
                    <SelectItem key={e.value} value={e.value}>
                      {e.label}
                    </SelectItem>
                  ))}
                  {storedEffortMissing && (
                    <SelectItem value={effortValue}>{normalizeEffortLabel(effortValue)}</SelectItem>
                  )}
                </SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Account" hint={accountHint}>
            <Select
              value={hostId === SANDBOX_HOST_CHOICE ? NONE : provider}
              onValueChange={(v) => setProvider(v || NONE)}
              onOpenChange={onDropdownOpenChange}
              disabled={
                isLoading ||
                hostId === SANDBOX_HOST_CHOICE ||
                (accountOptions.length === 0 && provider === NONE)
              }
            >
              <SelectTrigger className="w-full" data-testid="project-settings-account">
                <SelectValue placeholder="No default" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>No default</SelectItem>
                {accountOptions.map((p) => (
                  <SelectItem
                    key={p.name}
                    value={p.name}
                    disabled={!p.ready}
                    data-testid={`project-settings-account-${p.name}`}
                  >
                    {p.name}
                    {p.default ? " (host default)" : ""}
                    {p.ready ? "" : " · not signed in"}
                  </SelectItem>
                ))}
                {unlistedProviders.map((name) => (
                  <SelectItem key={name} value={name}>{`${name} (not listed here)`}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>

          {mcpEnabled && (
            <Field label="MCP services" hint="Turned on for new sessions in this project">
              <Popover
                open={mcpOpen}
                onOpenChange={(next) => {
                  if (mcpAuthorizing) return;
                  setMcpOpen(next);
                  onDropdownOpenChange(next);
                }}
              >
                <PopoverTrigger asChild>
                  <button
                    type="button"
                    disabled={isLoading}
                    data-testid="project-settings-mcp-services"
                    className="flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-3 text-ui outline-none disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <PlugIcon className="size-4 shrink-0 text-muted-foreground" />
                      <span
                        className={
                          mcpServices.length ? "truncate" : "truncate text-muted-foreground"
                        }
                      >
                        {mcpServices.length ? `${mcpServices.length} selected` : "No default"}
                      </span>
                    </span>
                    <ChevronDownIcon className="size-4 shrink-0 opacity-50" />
                  </button>
                </PopoverTrigger>
                <PopoverContent
                  align="end"
                  collisionPadding={12}
                  className="flex max-h-[var(--radix-popover-content-available-height)] w-72 max-w-[calc(100vw-2rem)] flex-col p-0"
                >
                  <div className="shrink-0 border-b border-border px-3 py-2.5">
                    <h3 className="text-sm font-medium">MCP services</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      New sessions in this project start with these. You can still change them per
                      session.
                    </p>
                  </div>
                  <McpRegistryPicker
                    attached={mcpServices}
                    catalog={mcpCatalog}
                    onToggle={(id, enabled) =>
                      setMcpServices((current) =>
                        enabled ? [...new Set([...current, id])] : current.filter((s) => s !== id),
                      )
                    }
                    busy={updateConfig.isPending}
                    onAuthorizingChange={setMcpAuthorizing}
                  />
                </PopoverContent>
              </Popover>
            </Field>
          )}

          {projectId !== null && (
            <FactoryOptInField
              projectId={projectId}
              onEnabledChange={reportFactoryEnabled}
              onPendingChange={setFactoryPending}
              disabled={updateConfig.isPending}
            />
          )}

          <div className="flex flex-col gap-1.5" data-testid="project-settings-labels">
            <div className="flex flex-col">
              <span className="font-medium text-ui">Default labels</span>
              <span className="text-muted-foreground text-sm">
                Added to sessions created in this project; a label set at creation wins. Moving an
                existing session here doesn't add them.
              </span>
            </div>
            <LabelEditor
              labels={labels}
              disabled={isLoading || loadFailed}
              onSet={(key, value) => setLabels((prev) => ({ ...prev, [key]: value }))}
              onRemove={(key) =>
                setLabels((prev) =>
                  Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)),
                )
              }
              emptyText="No default labels"
              testIdPrefix="project-settings-labels-editor"
              handleRef={labelEditorRef}
            />
            {labelsDirty && (
              <p
                className={
                  discardWarned ? "text-destructive text-sm" : "text-muted-foreground text-sm"
                }
                role={discardWarned ? "alert" : undefined}
                data-testid="project-settings-labels-unsaved"
              >
                {discardWarned
                  ? "Your label changes aren't saved. Save to keep them, or close again to discard them."
                  : "Unsaved. Save to apply these labels to new sessions."}
              </p>
            )}
          </div>

          {loadFailed && (
            <p
              className="text-destructive text-ui"
              role="alert"
              data-testid="project-settings-load-error"
            >
              Couldn't load this project's settings. Close and reopen to try again — saving is
              disabled so your existing defaults aren't overwritten.
            </p>
          )}
          {updateConfig.isError && (
            <p className="text-destructive text-ui" role="alert">
              {(updateConfig.error as Error).message}
            </p>
          )}
        </form>
        {/* Outside the scrolling form so Save stays in view on a short window. */}
        <DialogFooter className="border-t-0 bg-transparent">
          <Button
            type="button"
            variant="ghost"
            onClick={() => onOpenChange(false)}
            disabled={updateConfig.isPending}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="project-settings-form"
            data-testid="project-settings-save"
            loading={updateConfig.isPending}
            disabled={isLoading || loadFailed || factoryPending}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
