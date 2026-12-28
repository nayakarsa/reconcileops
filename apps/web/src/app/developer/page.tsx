"use client";

import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Bell,
  Check,
  CheckCircle2,
  Clock,
  Copy,
  Download,
  ExternalLink,
  GitBranch,
  KeyRound,
  Lock,
  Mail,
  Maximize2,
  Minus,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Trash2,
  Webhook,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import {
  API_BASE_URL,
  ApiError,
  apiFetch,
  formatEnumLabel,
  formatJakartaTime,
  type BackgroundJob,
  type DeveloperStateResponse,
  type IntegrationApp,
  type JobsResponse,
  type WebhookDelivery,
  type WebhookSubscription,
} from "@/lib/api";
import { useDemoContext } from "@/components/DemoContext";
import { StatusBanner, type BannerNotice } from "@/components/StatusBanner";
import { TableCardSkeleton } from "@/components/Skeleton";

// ============================================================================
// Local Developer Automation Flow Types (aligned with /internal/v1/developer/flows)
// ============================================================================

type AutomationStepKind = "TRIGGER" | "VALIDATE" | "TRANSFORM" | "ACTION" | "CONDITION";

type AutomationFlowStatus =
  | "DRAFT"
  | "PENDING_APPROVAL"
  | "ACTIVE"
  | "NEEDS_ATTENTION"
  | "PAUSED";

interface AutomationFlowStep {
  id: string;
  kind: AutomationStepKind;
  title: string;
  subtitle: string;
  config?: Record<string, unknown>;
  branches?: Array<{ label: string; target: string }>;
}

interface AutomationFlowTestStepResult {
  stepId: string;
  title: string;
  status: "PASSED" | "SKIPPED" | "BRANCHED";
  summary: string;
}

interface AutomationFlowTestRun {
  ranAt: string;
  durationMs: number;
  recordCount: number;
  passedSteps: number;
  totalSteps: number;
  finalOutcome: string;
  stepResults: AutomationFlowTestStepResult[];
}

interface AutomationFlowRecord {
  id: string;
  name: string;
  trigger: string;
  status: AutomationFlowStatus;
  subtitle?: string;
  runs7d: number;
  successRate: number | null;
  editedBy: string;
  updatedAt: string;
  steps: AutomationFlowStep[];
  lastTestRun?: AutomationFlowTestRun;
  submittedAt?: string;
  submittedBy?: string;
}

interface AutomationFlowTemplate {
  id: string;
  name: string;
  description: string;
  trigger: string;
  domain: string;
  steps: AutomationFlowStep[];
}

interface DeveloperFlowsResponse {
  flows: AutomationFlowRecord[];
  templates: AutomationFlowTemplate[];
}

type DevTab = "sandbox" | "flows" | "apps" | "webhooks";

interface StepCatalogItem {
  id: string;
  category: "NOTIFY" | "LOGIC" | "RECONCILE";
  kind: AutomationStepKind;
  title: string;
  subtitle: string;
  description: string;
}

const STEP_CATALOG: StepCatalogItem[] = [
  {
    id: "send-webhook",
    category: "NOTIFY",
    kind: "ACTION",
    title: "Send signed webhook",
    subtitle: "HMAC-SHA256 to an HTTPS endpoint",
    description: "HMAC-SHA256 to an HTTPS endpoint",
  },
  {
    id: "email-reviewer",
    category: "NOTIFY",
    kind: "ACTION",
    title: "Email reviewer",
    subtitle: "Ask reviewer-1 to approve",
    description: "Ask reviewer-1 to approve",
  },
  {
    id: "condition-branch",
    category: "LOGIC",
    kind: "CONDITION",
    title: "Condition",
    subtitle: "Branch on a field or result",
    description: "Branch on a field or result",
  },
  {
    id: "wait-approval",
    category: "LOGIC",
    kind: "ACTION",
    title: "Wait for approval",
    subtitle: "Pause until a Reviewer signs off",
    description: "Pause until a Reviewer signs off",
  },
  {
    id: "run-ap-match",
    category: "RECONCILE",
    kind: "ACTION",
    title: "Run AP 3-way match",
    subtitle: "PO vs GR vs invoice",
    description: "PO vs GR vs invoice",
  },
  {
    id: "run-pg-clearing",
    category: "RECONCILE",
    kind: "ACTION",
    title: "Run PG clearing",
    subtitle: "Gross - fees = bank credit",
    description: "Gross - fees = bank credit",
  },
];

const CANONICAL_WEBHOOK_EVENTS = [
  "resolution.approved",
  "ingestion.batch.committed",
  "ingestion.batch.rejected",
  "reconciliation.run.completed",
  "case.opened",
  "case.resolved",
  "contract.version.approved",
  "settlement.reconciled",
] as const;

const DEFAULT_BATCH_JSON = JSON.stringify(
  {
    sourceNamespace: "erp-open-api",
    recordType: "BANK_CREDIT",
    records: [
      {
        externalId: "API-BK-20261226-01",
        bookingDate: "2026-12-26",
        amount: "25000000",
        currency: "IDR",
        reference: "OPEN API TRANSFER INV-API-001",
        payerName: "PT API SANDBOX",
      },
    ],
  },
  null,
  2
);

function formatShortTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Jakarta",
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function renderColoredJson(value: unknown): React.ReactNode {
  const json = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  const lines = json.split("\n");
  return lines.map((line, idx) => {
    const parts = line.split(/("(?:\\.|[^"\\])*":|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\d+(?:\.\d+)?)/g);
    return (
      <div key={idx} className="flex leading-relaxed">
        <span className="w-7 shrink-0 select-none text-right pr-3 text-faint">
          {idx + 1}
        </span>
        <span className="whitespace-pre">
          {parts.map((part, pIdx) => {
            if (!part) return null;
            if (/^".*":$/.test(part)) {
              return (
                <span key={pIdx} className="text-accent">
                  {part}
                </span>
              );
            }
            if (/^".*"$/.test(part)) {
              return (
                <span key={pIdx} className="text-good">
                  {part}
                </span>
              );
            }
            if (/^(true|false|null)$/.test(part)) {
              return (
                <span key={pIdx} className="text-bad">
                  {part}
                </span>
              );
            }
            if (/^-?\d+(?:\.\d+)?$/.test(part)) {
              return (
                <span key={pIdx} className="text-warn">
                  {part}
                </span>
              );
            }
            return (
              <span key={pIdx} className="text-body">
                {part}
              </span>
            );
          })}
        </span>
      </div>
    );
  });
}

export default function DeveloperPortalPage() {
  const { demoUser, demoEnv, authUser, activeUserMeta, contextVersion } =
    useDemoContext();
  const activeRoles = useMemo(
    () =>
      (authUser && authUser.roles.length > 0
        ? authUser.roles
        : [activeUserMeta.role]
      ).map((r) => r.toUpperCase()),
    [authUser, activeUserMeta.role]
  );
  const isReviewerOnly =
    activeRoles.includes("REVIEWER") &&
    !activeRoles.includes("ADMIN") &&
    !activeRoles.includes("DEVELOPER");

  const [activeTab, setActiveTab] = useState<DevTab>(() =>
    isReviewerOnly ? "flows" : "sandbox"
  );
  const [state, setState] = useState<DeveloperStateResponse | null>(null);
  const [jobsState, setJobsState] = useState<JobsResponse | null>(null);
  const [jobsError, setJobsError] = useState<string | null>(null);
  const [flows, setFlows] = useState<AutomationFlowRecord[]>([]);
  const [templates, setTemplates] = useState<AutomationFlowTemplate[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [notice, setNotice] = useState<BannerNotice | null>(null);

  // ---- Tab 1: API Sandbox state ----
  const [sandboxMethod, setSandboxMethod] = useState<"POST" | "GET">("POST");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState("idem-7f3a9c");
  const [batchBodyJson, setBatchBodyJson] = useState(DEFAULT_BATCH_JSON);
  const [openApiResult, setOpenApiResult] = useState<{
    method: string;
    endpoint: string;
    status: number;
    durationMs: number;
    sizeBytes: number;
    body: unknown;
  } | null>(null);
  const [copiedResponse, setCopiedResponse] = useState(false);

  // ---- Tab 2: Flows state ----
  const [flowSearch, setFlowSearch] = useState("");
  const [flowStatusFilter, setFlowStatusFilter] = useState<string>("ALL");
  const [flowTriggerFilter, setFlowTriggerFilter] = useState<string>("ALL");
  const [selectedFlowId, setSelectedFlowId] = useState<string | null>(null);
  const [selectedStepId, setSelectedStepId] = useState<string | null>(null);
  const [rightPanelMode, setRightPanelMode] = useState<"inspector" | "test-run">("inspector");
  const [showAddStepPicker, setShowAddStepPicker] = useState(false);
  const [addStepQuery, setAddStepQuery] = useState("");
  const [canvasZoom, setCanvasZoom] = useState(100);
  const [showNewFlowModal, setShowNewFlowModal] = useState(false);
  const [newFlowName, setNewFlowName] = useState("");
  const [newFlowTrigger, setNewFlowTrigger] = useState("api.batch.received");
  const [inspectorStepTitle, setInspectorStepTitle] = useState("");
  const [inspectorTiers, setInspectorTiers] = useState<Record<string, boolean>>({
    tier1: true,
    tier2: true,
    tier3: false,
    tier4: true,
  });
  const [inspectorTolerance, setInspectorTolerance] = useState("Rp0 · from tenant policy");
  const [inspectorNoCandidate, setInspectorNoCandidate] = useState("Open exception case");

  // ---- Tab 3: Integration Apps state ----
  const [appName, setAppName] = useState("ERP Connector Sandbox");
  const [appNamespaces, setAppNamespaces] = useState("erp-open-api,bca-corp-main");
  const [appScopes, setAppScopes] = useState("ingestion:write,results:read");
  const [oneTimeSecret, setOneTimeSecret] = useState<{
    appName: string;
    secret: string;
  } | null>(null);
  const [copiedSecret, setCopiedSecret] = useState(false);
  const [confirmRevokeAppId, setConfirmRevokeAppId] = useState<string | null>(
    null
  );

  // ---- Tab 4: Webhooks state ----
  const [webhookUrl, setWebhookUrl] = useState("https://webhook.example.com/reconcileops");
  const [selectedWebhookEvents, setSelectedWebhookEvents] = useState<string[]>([
    "resolution.approved",
    "ingestion.batch.committed",
    "case.opened",
  ]);
  const [oneTimeWebhookSecret, setOneTimeWebhookSecret] = useState<string | null>(null);
  const [lastTestEvent, setLastTestEvent] = useState<{
    delivery: WebhookDelivery;
    headers: Record<string, string>;
    payload: Record<string, unknown>;
  } | null>(null);

  useEffect(() => {
    if (isReviewerOnly && activeTab !== "flows") {
      setActiveTab("flows");
    }
  }, [isReviewerOnly, activeTab]);

  const loadState = useCallback(async () => {
    setLoading(true);
    setJobsError(null);

    if (isReviewerOnly) {
      setState(null);
      setJobsState(null);
      try {
        const flowsRes = await apiFetch<DeveloperFlowsResponse>(
          "/internal/v1/developer/flows",
          {
            demoUser,
            demoEnv,
          }
        );
        setFlows(flowsRes.flows ?? []);
        setTemplates(flowsRes.templates ?? []);
      } catch (err) {
        setNotice({
          type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
          title: "Failed to load Flows",
          message: err instanceof Error ? err.message : "Unknown error",
        });
      } finally {
        setLoading(false);
      }
      return;
    }

    const [devResult, jobsResult, flowsResult] = await Promise.allSettled([
      apiFetch<DeveloperStateResponse>("/internal/v1/developer/state", {
        demoUser,
        demoEnv,
      }),
      apiFetch<JobsResponse>("/internal/v1/jobs", {
        demoUser,
        demoEnv,
      }),
      apiFetch<DeveloperFlowsResponse>("/internal/v1/developer/flows", {
        demoUser,
        demoEnv,
      }),
    ]);

    if (devResult.status === "fulfilled") {
      setState(devResult.value);
    } else {
      const err = devResult.reason;
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to load Developer Portal",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    }

    if (jobsResult.status === "fulfilled") {
      setJobsState(jobsResult.value);
    } else {
      const err = jobsResult.reason;
      setJobsState(null);
      setJobsError(err instanceof Error ? err.message : "Failed to load jobs queue");
    }

    if (flowsResult.status === "fulfilled") {
      setFlows(flowsResult.value.flows ?? []);
      setTemplates(flowsResult.value.templates ?? []);
    }

    setLoading(false);
  }, [demoUser, demoEnv, isReviewerOnly]);

  useEffect(() => {
    void loadState();
  }, [loadState, contextVersion]);

  const selectedFlow = useMemo(
    () => flows.find((f) => f.id === selectedFlowId) ?? null,
    [flows, selectedFlowId]
  );

  const selectedStep = useMemo(() => {
    if (!selectedFlow) return null;
    return (
      selectedFlow.steps.find((s) => s.id === selectedStepId) ??
      selectedFlow.steps.find((s) => s.kind === "ACTION") ??
      selectedFlow.steps[0] ??
      null
    );
  }, [selectedFlow, selectedStepId]);

  useEffect(() => {
    if (selectedStep) {
      setInspectorStepTitle(selectedStep.title);
      const cfg = selectedStep.config ?? {};
      if (Array.isArray(cfg.tiers)) {
        const tiers = cfg.tiers as string[];
        setInspectorTiers({
          tier1: tiers.some((t) => t.toLowerCase().includes("1")),
          tier2: tiers.some((t) => t.toLowerCase().includes("2")),
          tier3: tiers.some((t) => t.toLowerCase().includes("3")),
          tier4: tiers.some((t) => t.toLowerCase().includes("4")),
        });
      }
      if (typeof cfg.tolerance === "string") {
        setInspectorTolerance(cfg.tolerance);
      }
      if (typeof cfg.ifNoCandidate === "string") {
        setInspectorNoCandidate(cfg.ifNoCandidate);
      }
    }
  }, [selectedStep]);

  const handleCopy = async (text: string, which: "secret" | "response") => {
    try {
      await navigator.clipboard.writeText(text);
      if (which === "secret") {
        setCopiedSecret(true);
        setTimeout(() => setCopiedSecret(false), 1800);
      } else {
        setCopiedResponse(true);
        setTimeout(() => setCopiedResponse(false), 1800);
      }
    } catch {
      // ignore clipboard errors
    }
  };

  // ---- API Sandbox Handlers ----
  const handleFormatJson = () => {
    try {
      const parsed = JSON.parse(batchBodyJson);
      setBatchBodyJson(JSON.stringify(parsed, null, 2));
    } catch (err) {
      setNotice({
        type: "error",
        title: "Invalid JSON Body",
        message: err instanceof Error ? err.message : "Could not parse JSON",
      });
    }
  };

  const handleSendSandboxRequest = async () => {
    if (!apiKeyInput.trim()) {
      setNotice({
        type: "error",
        title: "Missing Bearer API Key",
        message:
          "Create an Integration App in the Integration apps tab or paste a valid Bearer API key into the Authorization header.",
      });
      return;
    }

    const endpoint =
      sandboxMethod === "POST" ? "/api/v1/ingestion/batches" : "/api/v1/results";
    setBusyKey("sandbox-send");
    setNotice(null);
    const started = performance.now();

    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${apiKeyInput.trim()}`,
      };
      if (sandboxMethod === "POST") {
        headers["Content-Type"] = "application/json";
        headers["Idempotency-Key"] = idempotencyKey.trim();
      }

      const res = await fetch(`${API_BASE_URL}${endpoint}`, {
        method: sandboxMethod,
        headers,
        body: sandboxMethod === "POST" ? batchBodyJson : undefined,
      });

      const text = await res.text();
      const durationMs = Math.max(1, Math.round(performance.now() - started));
      const sizeBytes = new Blob([text]).size;

      let body: unknown = text;
      try {
        body = JSON.parse(text);
      } catch {
        // plain text fallback
      }

      setOpenApiResult({
        method: sandboxMethod,
        endpoint,
        status: res.status,
        durationMs,
        sizeBytes,
        body,
      });

      setNotice({
        type: res.ok ? "success" : res.status === 409 ? "forbidden" : "error",
        title: `${sandboxMethod} ${endpoint} → HTTP ${res.status}`,
        message:
          res.status === 202 || res.status === 200
            ? "Request succeeded. Re-send with the same Idempotency-Key for 200 Replayed, or change the body with the same key to verify 409 Conflict."
            : res.status === 409
            ? "Idempotency Conflict (HTTP 409) — same Idempotency-Key reused with a different payload."
            : "Open API returned a non-2xx response. Inspect the JSON response panel.",
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: "error",
        title: "Open API Network Error",
        message: err instanceof Error ? err.message : "Failed to reach API",
      });
    } finally {
      setBusyKey(null);
    }
  };

  // ---- Flows Handlers ----
  const handleCreateFlow = async (
    name: string,
    trigger: string,
    templateId?: string
  ) => {
    setBusyKey("create-flow");
    setNotice(null);
    try {
      const res = await apiFetch<{ flow: AutomationFlowRecord }>(
        "/internal/v1/developer/flows",
        {
          method: "POST",
          body: JSON.stringify({
            name: name.trim(),
            trigger: trigger.trim(),
            ...(templateId ? { templateId } : {}),
          }),
          demoUser,
          demoEnv,
        }
      );
      setFlows((prev) => [res.flow, ...prev]);
      setSelectedFlowId(res.flow.id);
      setSelectedStepId(res.flow.steps[0]?.id ?? null);
      setRightPanelMode("inspector");
      setShowNewFlowModal(false);
      setNewFlowName("");
      setNotice({
        type: "success",
        title: `Flow "${res.flow.name}" created`,
        message: "Opened in the Visual Flow Builder. Edit steps, run a sandbox test, or submit for approval.",
      });
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Failed to create flow",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSaveStepEdit = async () => {
    if (!selectedFlow || !selectedStep) return;
    setBusyKey("save-step");
    setNotice(null);

    const activeTierLabels: string[] = [];
    if (inspectorTiers.tier1) activeTierLabels.push("Tier 1");
    if (inspectorTiers.tier2) activeTierLabels.push("Tier 2");
    if (inspectorTiers.tier3) activeTierLabels.push("Tier 3");
    if (inspectorTiers.tier4) activeTierLabels.push("Tier 4");

    const isMatchAction =
      selectedStep.kind === "ACTION" &&
      selectedStep.title.toLowerCase().includes("match");

    const updatedSteps: AutomationFlowStep[] = selectedFlow.steps.map((step) => {
      if (step.id !== selectedStep.id) return step;
      return {
        ...step,
        title: inspectorStepTitle.trim() || step.title,
        subtitle: isMatchAction
          ? activeTierLabels.join(" · ") || "No tiers selected"
          : step.subtitle,
        config: {
          ...(step.config ?? {}),
          ...(isMatchAction
            ? {
                tiers: activeTierLabels,
                tolerance: inspectorTolerance,
                ifNoCandidate: inspectorNoCandidate,
              }
            : {}),
        },
      };
    });

    try {
      const res = await apiFetch<{ flow: AutomationFlowRecord }>(
        `/internal/v1/developer/flows/${selectedFlow.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ steps: updatedSteps }),
          demoUser,
          demoEnv,
        }
      );
      setFlows((prev) => prev.map((f) => (f.id === res.flow.id ? res.flow : f)));
      setNotice({
        type: "success",
        title: "Step updated",
        message: `Saved configuration for "${inspectorStepTitle.trim() || selectedStep.title}".`,
      });
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to save step",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleAddStepToFlow = async (item: StepCatalogItem) => {
    if (!selectedFlow) return;
    setBusyKey(`add-step-${item.id}`);
    setNotice(null);

    const newStep: AutomationFlowStep = {
      id: `${selectedFlow.id}-step-${Date.now().toString(36)}`,
      kind: item.kind,
      title: item.title,
      subtitle: item.subtitle,
      ...(item.kind === "CONDITION"
        ? {
            branches: [
              { label: "yes", target: "Continue flow" },
              { label: "no", target: "Open exception case" },
            ],
          }
        : {}),
    };

    const updatedSteps = [...selectedFlow.steps, newStep];

    try {
      const res = await apiFetch<{ flow: AutomationFlowRecord }>(
        `/internal/v1/developer/flows/${selectedFlow.id}`,
        {
          method: "PATCH",
          body: JSON.stringify({ steps: updatedSteps }),
          demoUser,
          demoEnv,
        }
      );
      setFlows((prev) => prev.map((f) => (f.id === res.flow.id ? res.flow : f)));
      setSelectedStepId(newStep.id);
      setShowAddStepPicker(false);
      setRightPanelMode("inspector");
      setNotice({
        type: "success",
        title: `Added step "${item.title}"`,
        message: `Appended to ${res.flow.name} (${res.flow.steps.length} steps total).`,
      });
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Failed to add step",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestRunFlow = async (flowId: string) => {
    setBusyKey(`test-run-${flowId}`);
    setNotice(null);
    try {
      const res = await apiFetch<{
        flow: AutomationFlowRecord;
        testRun: AutomationFlowTestRun;
      }>(`/internal/v1/developer/flows/${flowId}/test-run`, {
        method: "POST",
        demoUser,
        demoEnv,
      });
      setFlows((prev) => prev.map((f) => (f.id === res.flow.id ? res.flow : f)));
      setShowAddStepPicker(false);
      setRightPanelMode("test-run");
      setNotice({
        type: "success",
        title: `Sandbox test run passed (${res.testRun.durationMs} ms)`,
        message: res.testRun.finalOutcome,
      });
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Test run failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitFlowForApproval = async (flowId: string) => {
    setBusyKey(`submit-flow-${flowId}`);
    setNotice(null);
    try {
      const res = await apiFetch<{ flow: AutomationFlowRecord }>(
        `/internal/v1/developer/flows/${flowId}/submit`,
        {
          method: "POST",
          demoUser,
          demoEnv,
        }
      );
      setFlows((prev) => prev.map((f) => (f.id === res.flow.id ? res.flow : f)));
      setNotice({
        type: "success",
        title: `Flow "${res.flow.name}" submitted for approval`,
        message: `Status updated to ${formatEnumLabel(res.flow.status)}. A Reviewer or Admin can approve activation.`,
      });
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Failed to submit flow",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleApproveFlow = async (flowId: string) => {
    setBusyKey(`approve-flow-${flowId}`);
    setNotice(null);
    try {
      const res = await apiFetch<{ flow: AutomationFlowRecord }>(
        `/internal/v1/developer/flows/${flowId}/approve`,
        {
          method: "POST",
          demoUser,
          demoEnv,
        }
      );
      setFlows((prev) => prev.map((f) => (f.id === res.flow.id ? res.flow : f)));
      setNotice({
        type: "success",
        title: `Flow "${res.flow.name}" approved & activated`,
        message: `Status updated to ${formatEnumLabel(res.flow.status)}.`,
      });
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Maker-Checker / RBAC Violation (HTTP 403)"
            : "Failed to approve flow",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleDownloadTestLog = (flow: AutomationFlowRecord) => {
    if (!flow.lastTestRun) return;
    const blob = new Blob(
      [JSON.stringify({ flowId: flow.id, flowName: flow.name, testRun: flow.lastTestRun }, null, 2)],
      { type: "application/json" }
    );
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${flow.id}-test-run.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  };

  // ---- Integration Apps Handlers ----
  const handleCreateApp = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusyKey("create-app");
    setNotice(null);
    try {
      const res = await apiFetch<{ app: IntegrationApp; oneTimeSecret: string }>(
        "/internal/v1/developer/apps",
        {
          method: "POST",
          body: JSON.stringify({
            name: appName,
            sourceNamespaces: appNamespaces
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
            scopes: appScopes
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean),
          }),
          demoUser,
          demoEnv,
        }
      );
      setOneTimeSecret({ appName: res.app.name, secret: res.oneTimeSecret });
      setApiKeyInput(res.oneTimeSecret);
      setNotice({
        type: "success",
        title: `Integration App "${res.app.name}" Created`,
        message:
          "One-time API key generated and auto-filled into the API sandbox Authorization header. Copy it now — it will never be shown again.",
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Failed to create Integration App",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleActivateApp = async (appId: string) => {
    setBusyKey(`activate-${appId}`);
    setNotice(null);
    try {
      const res = await apiFetch<{ app: IntegrationApp; oneTimeSecret?: string }>(
        `/internal/v1/developer/apps/${appId}/activate`,
        {
          method: "POST",
          demoUser,
          demoEnv,
        }
      );
      if (res.oneTimeSecret) {
        setOneTimeSecret({ appName: res.app?.name ?? appId, secret: res.oneTimeSecret });
        setApiKeyInput(res.oneTimeSecret);
      }
      setNotice({
        type: "success",
        title: `App ${res.app?.name ?? appId} Activated for PRODUCTION`,
        message: res.oneTimeSecret
          ? "A new production API key secret has been generated and is displayed once below. Copy it now."
          : `Activated by ${authUser?.email ?? demoUser}.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Admin Role Required (HTTP 403)"
            : "Failed to activate app",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRotateAppKey = async (app: IntegrationApp) => {
    setBusyKey(`rotate-${app.id}`);
    setNotice(null);
    try {
      const res = await apiFetch<{
        app?: IntegrationApp;
        oneTimeSecret?: string;
        apiKey?: string;
      }>(`/internal/v1/developer/apps/${app.id}/rotate-key`, {
        method: "POST",
        demoUser,
        demoEnv,
      });
      const newSecret = res.oneTimeSecret ?? res.apiKey;
      if (newSecret) {
        setOneTimeSecret({
          appName: res.app?.name ?? app.name,
          secret: newSecret,
        });
        setApiKeyInput(newSecret);
      }
      setNotice({
        type: "success",
        title: `API key rotated for "${res.app?.name ?? app.name}"`,
        message: newSecret
          ? "A new one-time API key has been generated and auto-filled into the API sandbox Authorization header. Copy it now — the previous key has been invalidated."
          : `Key rotated by ${authUser?.email ?? demoUser}.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title:
          err instanceof ApiError && err.status === 403
            ? "Permission Denied (HTTP 403)"
            : "Failed to rotate API key",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevokeApp = async (appId: string) => {
    setBusyKey(`revoke-${appId}`);
    setConfirmRevokeAppId(null);
    setNotice(null);
    try {
      await apiFetch(`/internal/v1/developer/apps/${appId}/revoke`, {
        method: "POST",
        demoUser,
        demoEnv,
      });
      setNotice({
        type: "success",
        title: `App ${appId} Key Revoked`,
        message: "API key has been permanently revoked.",
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Failed to revoke app",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const toggleWebhookEvent = (ev: string) => {
    setSelectedWebhookEvents((prev) =>
      prev.includes(ev) ? prev.filter((item) => item !== ev) : [...prev, ev]
    );
  };

  // ---- Webhooks Handlers ----
  const registerWebhook = async (targetUrl: string) => {
    if (selectedWebhookEvents.length === 0) {
      setNotice({
        type: "error",
        title: "Select at least one webhook event",
        message: "Choose one or more canonical event types before registering.",
      });
      return;
    }
    setBusyKey("create-webhook");
    setNotice(null);
    try {
      const res = await apiFetch<{
        subscription: WebhookSubscription;
        oneTimeWebhookSecret: string;
      }>("/internal/v1/developer/webhooks", {
        method: "POST",
        body: JSON.stringify({
          url: targetUrl,
          eventTypes: selectedWebhookEvents,
        }),
        demoUser,
        demoEnv,
      });
      setOneTimeWebhookSecret(res.oneTimeWebhookSecret);
      setNotice({
        type: "success",
        title: `Webhook Subscribed (${res.subscription.id})`,
        message: `HTTPS endpoint registered: ${res.subscription.url}. One-time signing secret displayed below.`,
      });
      await loadState();
    } catch (err) {
      const isSsrf = err instanceof ApiError && err.status === 422;
      setNotice({
        type: isSsrf || (err instanceof ApiError && err.status === 403) ? "forbidden" : "error",
        title: isSsrf
          ? "Anti-SSRF Guard Blocked URL (HTTP 422)"
          : "Webhook Registration Failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleTestWebhook = async (subId: string) => {
    setBusyKey(`test-wh-${subId}`);
    setNotice(null);
    try {
      const res = await apiFetch<{
        delivery: WebhookDelivery;
        headers: Record<string, string>;
        payload: Record<string, unknown>;
      }>(`/internal/v1/developer/webhooks/${subId}/test`, {
        method: "POST",
        demoUser,
        demoEnv,
      });
      setLastTestEvent(res);
      const isDelivered = res.delivery.status === "DELIVERED";
      const errDetail = res.delivery.errorMessage || res.delivery.errorSummary;
      setNotice({
        type: isDelivered ? "success" : "error",
        title: isDelivered
          ? `Signed test event delivered (${res.delivery.id})`
          : `Signed test event ${formatEnumLabel(res.delivery.status).toLowerCase()} (${res.delivery.id})`,
        message: isDelivered
          ? "Inspect the X-Reconcile-Signature HMAC header and minimal payload below."
          : `${errDetail ? `${errDetail} · ` : ""}Status: ${formatEnumLabel(res.delivery.status)}. Inspect the signed payload below or retry.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Webhook Test Event Failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  const handleRedrive = async (deliveryId: string) => {
    setBusyKey(`redrive-${deliveryId}`);
    setNotice(null);
    try {
      const res = await apiFetch<{ delivery: WebhookDelivery }>(
        `/internal/v1/developer/deliveries/${deliveryId}/redrive`,
        {
          method: "POST",
          demoUser,
          demoEnv,
        }
      );
      const isDelivered = res.delivery.status === "DELIVERED";
      const errDetail = res.delivery.errorMessage || res.delivery.errorSummary;
      setNotice({
        type: isDelivered ? "success" : "error",
        title: isDelivered
          ? `Delivery ${res.delivery.id} redriven & delivered`
          : `Delivery ${res.delivery.id} redrive ${formatEnumLabel(res.delivery.status).toLowerCase()}`,
        message: `Status: ${formatEnumLabel(res.delivery.status)} (attempts: ${res.delivery.attemptCount ?? 1})${errDetail ? ` · ${errDetail}` : ""}.`,
      });
      await loadState();
    } catch (err) {
      setNotice({
        type: err instanceof ApiError && err.status === 403 ? "forbidden" : "error",
        title: "Delivery Redrive Failed",
        message: err instanceof Error ? err.message : "Unknown error",
      });
    } finally {
      setBusyKey(null);
    }
  };

  // Filtered flows
  const uniqueTriggers = useMemo(
    () => Array.from(new Set(flows.map((f) => f.trigger))),
    [flows]
  );

  const filteredFlows = useMemo(() => {
    return flows.filter((f) => {
      if (flowStatusFilter !== "ALL" && f.status !== flowStatusFilter) return false;
      if (flowTriggerFilter !== "ALL" && f.trigger !== flowTriggerFilter) return false;
      if (flowSearch.trim()) {
        const q = flowSearch.toLowerCase();
        return (
          f.name.toLowerCase().includes(q) ||
          f.trigger.toLowerCase().includes(q) ||
          (f.subtitle ?? "").toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [flows, flowSearch, flowStatusFilter, flowTriggerFilter]);

  const filteredCatalog = useMemo(() => {
    if (!addStepQuery.trim()) return STEP_CATALOG;
    const q = addStepQuery.toLowerCase();
    return STEP_CATALOG.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
    );
  }, [addStepQuery]);

  const allTabs: Array<{ id: DevTab; label: string; count?: number }> = [
    { id: "sandbox", label: "API sandbox" },
    { id: "flows", label: "Flows", count: flows.length },
    { id: "apps", label: "Integration apps", count: state?.apps.length ?? 0 },
    { id: "webhooks", label: "Webhooks", count: state?.webhooks.length ?? 0 },
  ];
  const tabs = isReviewerOnly
    ? allTabs.filter((t) => t.id === "flows")
    : allTabs;

  const isSandboxPreviewResponse = !openApiResult;
  const displayResponse = openApiResult ?? {
    method: "POST",
    endpoint: "/api/v1/ingestion/batches",
    status: 202,
    durationMs: 104,
    sizeBytes: 326,
    body: {
      batchId: "bat_01JMTQ9K",
      status: "ACCEPTED",
      idempotentReplay: false,
      records: {
        received: 1,
        committed: 1,
        quarantined: 0,
      },
      links: {
        results: "/api/v1/results?batchId=bat_01JMTQ9K",
      },
    },
  };

  return (
    <div className="space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-[28px] leading-tight font-medium tracking-[-0.025em] text-ink">
            Developer
          </h1>
          <p className="text-[14px] text-muted mt-0.5">
            OpenAPI v1, automation flows and signed webhooks.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <a
            href={`${API_BASE_URL}/openapi/v1/docs`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
          >
            <ExternalLink className="h-3.5 w-3.5 text-muted" />
            OpenAPI docs
          </a>
          <a
            href={`${API_BASE_URL}/openapi/v1`}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle transition-colors"
          >
            <Download className="h-3.5 w-3.5 text-muted" />
            Download spec
          </a>
          <button
            type="button"
            onClick={() => void loadState()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle disabled:opacity-50 transition-colors"
            title="Refresh"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-muted ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {/* 4 Underline Page Tabs */}
      <div className="border-b border-line flex items-center gap-6 overflow-x-auto">
        {tabs.map((tab) => {
          const isActive = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`pb-3 text-[14px] inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap ${
                isActive
                  ? "border-accent text-ink font-medium"
                  : "border-transparent text-muted hover:text-ink font-medium"
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== undefined && (
                <span
                  className={`text-[12px] font-mono px-2 py-0.5 rounded-full ${
                    isActive
                      ? "bg-accent-soft text-accent"
                      : "bg-sunken text-body"
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <StatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {loading && !state && flows.length === 0 ? (
        <TableCardSkeleton rows={4} cols={5} />
      ) : (
        <>
          {/* ================================================================== */}
          {/* TAB 1: API SANDBOX                                                 */}
          {/* ================================================================== */}
          {!isReviewerOnly && activeTab === "sandbox" && (
        <div className="space-y-5">
          {/* Subtle role permission notice */}
          <div className="flex items-center gap-2 text-[13px] text-muted">
            <Lock className="h-3.5 w-3.5 text-muted shrink-0" />
            <span>
              Creating integration apps needs{" "}
              <span className="font-mono text-ink">integration:manage</span>. You are{" "}
              <span className="font-mono text-ink">{authUser?.email ?? demoUser}</span> ({demoEnv}).
            </span>
          </div>

          {/* Postman-Style Request Bar */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
            <div className="flex-1 flex items-center rounded-xl border border-line-strong bg-white px-2 py-1.5 focus-within:border-accent">
              <select
                value={sandboxMethod}
                onChange={(e) => setSandboxMethod(e.target.value as "POST" | "GET")}
                className={`rounded-md px-2.5 py-1 text-[13px] font-mono font-medium focus:outline-none cursor-pointer ${
                  sandboxMethod === "POST"
                    ? "bg-good-soft text-good"
                    : "bg-accent-soft text-accent"
                }`}
              >
                <option value="POST">POST</option>
                <option value="GET">GET</option>
              </select>
              <div className="ml-3 flex-1 font-mono text-[13px] text-muted truncate">
                <span>{API_BASE_URL}</span>
                <span className="text-ink font-medium">
                  {sandboxMethod === "POST"
                    ? "/api/v1/ingestion/batches"
                    : "/api/v1/results"}
                </span>
              </div>
            </div>

            <button
              type="button"
              onClick={() => void handleSendSandboxRequest()}
              disabled={busyKey === "sandbox-send"}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50 shrink-0 transition-colors"
            >
              <Send className="h-3.5 w-3.5" />
              {busyKey === "sandbox-send" ? "Sending..." : "Send request"}
            </button>
          </div>

          {/* 2-Column Split: Request & Response */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Left: Request */}
            <div className="space-y-4">
              <div className="text-[14px] font-medium text-ink">Request</div>

              {/* Headers Card */}
              <div className="rounded-2xl border border-line bg-white divide-y divide-line text-[13px]">
                <div className="px-4 py-2.5 flex items-center gap-3">
                  <span className="w-32 shrink-0 text-muted">Authorization</span>
                  <div className="flex-1 min-w-0 flex items-center gap-1.5 font-mono">
                    <span className="text-muted">Bearer</span>
                    <input
                      type="text"
                      value={apiKeyInput}
                      onChange={(e) => setApiKeyInput(e.target.value)}
                      placeholder="rk_test_••••••••••••14fa"
                      className="flex-1 min-w-0 text-ink placeholder:text-muted focus:outline-none bg-transparent"
                    />
                  </div>
                </div>

                <div className="px-4 py-2.5 flex items-center gap-3">
                  <span className="w-32 shrink-0 text-muted">Idempotency-Key</span>
                  <input
                    type="text"
                    value={idempotencyKey}
                    onChange={(e) => setIdempotencyKey(e.target.value)}
                    className="flex-1 min-w-0 font-mono text-ink focus:outline-none bg-transparent"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      setIdempotencyKey(`idem-${Math.random().toString(36).slice(2, 8)}`)
                    }
                    className="text-[13px] font-medium text-accent hover:text-accent-hover shrink-0"
                  >
                    Regenerate
                  </button>
                </div>

                <div className="px-4 py-2.5 flex items-center gap-3">
                  <span className="w-32 shrink-0 text-muted">Content-Type</span>
                  <span className="font-mono text-ink">application/json</span>
                </div>
              </div>

              {/* Body Editor */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-[14px] font-medium text-ink">Body</span>
                  <button
                    type="button"
                    onClick={handleFormatJson}
                    className="text-[13px] font-medium text-accent hover:text-accent-hover"
                  >
                    Format JSON
                  </button>
                </div>
                <div className="rounded-2xl border border-line bg-subtle overflow-hidden focus-within:border-accent focus-within:bg-white transition-colors">
                  <textarea
                    rows={14}
                    value={batchBodyJson}
                    onChange={(e) => setBatchBodyJson(e.target.value)}
                    spellCheck={false}
                    className="w-full p-4 font-mono text-[13px] leading-relaxed text-ink bg-transparent focus:outline-none resize-y"
                  />
                </div>
              </div>
            </div>

            {/* Right: Response */}
            <div className="space-y-4">
              <div className="text-[14px] font-medium text-ink">Response</div>

              {/* Status & Timing Strip */}
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2.5 text-[13px]">
                  <span
                    className={`inline-flex px-2 py-0.5 rounded-full font-mono font-medium ${
                      displayResponse.status >= 200 && displayResponse.status < 300
                        ? "bg-good-soft text-good"
                        : displayResponse.status === 409
                        ? "bg-bad-soft text-bad"
                        : "bg-warn-soft text-warn"
                    }`}
                  >
                    {displayResponse.status}{" "}
                    {displayResponse.status === 202
                      ? "Accepted"
                      : displayResponse.status === 200
                      ? "OK"
                      : displayResponse.status === 409
                      ? "Conflict"
                      : ""}
                  </span>
                  <span className="font-mono text-muted">
                    {displayResponse.durationMs} ms · {displayResponse.sizeBytes} B
                  </span>
                  {isSandboxPreviewResponse && (
                    <span className="text-[12px] text-faint">(example)</span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handleCopy(
                      JSON.stringify(displayResponse.body, null, 2),
                      "response"
                    )
                  }
                  className="text-[13px] font-medium text-accent hover:text-accent-hover"
                >
                  {copiedResponse ? "Copied" : "Copy"}
                </button>
              </div>

              {/* Syntax-Styled JSON Viewer */}
              <div className="rounded-2xl border border-line bg-subtle p-4 font-code text-[13px] overflow-auto max-h-[300px]">
                {renderColoredJson(displayResponse.body)}
              </div>

              {/* Idempotency Reference Strip */}
              <div className="rounded-2xl border border-line bg-white divide-y divide-line text-[13px]">
                <div className="px-4 py-2.5 flex items-center justify-between">
                  <span className="text-body">Same key, same body</span>
                  <span className="font-mono text-[12px] font-medium px-2 py-0.5 rounded-full bg-sunken text-body">
                    200 Replayed
                  </span>
                </div>
                <div className="px-4 py-2.5 flex items-center justify-between">
                  <span className="text-body">Same key, different body</span>
                  <span className="font-mono text-[12px] font-medium px-2 py-0.5 rounded-full bg-bad-soft text-bad">
                    409 Conflict
                  </span>
                </div>
                <div className="px-4 py-2.5 flex items-center justify-between">
                  <span className="text-body">New key</span>
                  <span className="font-mono text-[12px] font-medium px-2 py-0.5 rounded-full bg-good-soft text-good">
                    202 Accepted
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Recent Open API Batches */}
          {state && state.recentApiBatches.length > 0 && (
            <div className="rounded-2xl border border-line bg-white p-4 space-y-2.5">
              <div className="text-[13px] font-medium text-ink">
                Recent Open API Batches ({state.recentApiBatches.length})
              </div>
              <div className="flex flex-wrap gap-2">
                {state.recentApiBatches.map((b) => (
                  <div
                    key={b.id}
                    className="text-[12px] font-mono bg-subtle border border-line rounded-lg px-3 py-1.5 text-body"
                  >
                    <span className="font-medium text-ink">
                      {b.batchId ?? b.id}
                    </span>{" "}
                    · {b.status}
                    {b.idempotencyKey ? ` · ${b.idempotencyKey}` : ""}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 2: FLOWS (LIST VIEW + VISUAL FLOW BUILDER + ADD STEP + TEST RUN)*/}
      {/* ================================================================== */}
      {activeTab === "flows" && !selectedFlow && (
        <div className="space-y-6">
          {/* Search & Filter Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5 flex-1 min-w-[260px]">
              <div className="relative flex-1 max-w-xs">
                <Search className="h-3.5 w-3.5 text-faint absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={flowSearch}
                  onChange={(e) => setFlowSearch(e.target.value)}
                  placeholder="Search flows"
                  className="w-full rounded-lg border border-line-strong bg-white pl-8 pr-3 py-2 text-[13px] text-ink placeholder:text-muted focus:outline-none focus:border-accent"
                />
              </div>
              <select
                value={flowStatusFilter}
                onChange={(e) => setFlowStatusFilter(e.target.value)}
                className="rounded-lg border border-line-strong bg-white px-3 py-2 text-[13px] text-ink focus:outline-none focus:border-accent"
              >
                <option value="ALL">Status: Any</option>
                <option value="DRAFT">Draft</option>
                <option value="ACTIVE">Active</option>
                <option value="PENDING_APPROVAL">Pending approval</option>
                <option value="NEEDS_ATTENTION">Needs attention</option>
              </select>
              <select
                value={flowTriggerFilter}
                onChange={(e) => setFlowTriggerFilter(e.target.value)}
                className="rounded-lg border border-line-strong bg-white px-3 py-2 text-[13px] text-ink focus:outline-none focus:border-accent"
              >
                <option value="ALL">Trigger: Any</option>
                {uniqueTriggers.map((tr) => (
                  <option key={tr} value={tr}>
                    {tr}
                  </option>
                ))}
              </select>
            </div>

            {!isReviewerOnly && (
              <button
                type="button"
                onClick={() => setShowNewFlowModal(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium transition-colors"
              >
                <Plus className="h-3.5 w-3.5" />
                New flow
              </button>
            )}
          </div>

          {/* New Flow Inline Modal */}
          {!isReviewerOnly && showNewFlowModal && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!newFlowName.trim()) return;
                void handleCreateFlow(newFlowName, newFlowTrigger);
              }}
              className="rounded-2xl border border-accent/30 bg-white p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <span className="text-[13px] font-medium text-ink">
                  Create new automation flow
                </span>
                <button
                  type="button"
                  onClick={() => setShowNewFlowModal(false)}
                  className="text-muted hover:text-ink"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  type="text"
                  value={newFlowName}
                  onChange={(e) => setNewFlowName(e.target.value)}
                  placeholder="e.g. Mandiri MT940 -> AR match"
                  className="sm:col-span-2 rounded-lg border border-line-strong px-3 py-2 text-[13px] text-ink focus:outline-none focus:border-accent"
                  required
                />
                <select
                  value={newFlowTrigger}
                  onChange={(e) => setNewFlowTrigger(e.target.value)}
                  className="rounded-lg border border-line-strong px-3 py-2 text-[13px] font-mono text-ink focus:outline-none focus:border-accent"
                >
                  <option value="api.batch.received">api.batch.received</option>
                  <option value="csv.uploaded">csv.uploaded</option>
                  <option value="settlement.file.received">settlement.file.received</option>
                  <option value="document.extracted">document.extracted</option>
                  <option value="contract.approved">contract.approved</option>
                  <option value="case.opened">case.opened</option>
                </select>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowNewFlowModal(false)}
                  className="px-3 py-1.5 rounded-lg border border-line-strong text-[13px] font-medium text-ink"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busyKey === "create-flow"}
                  className="px-3.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                >
                  {busyKey === "create-flow" ? "Creating..." : "Create flow"}
                </button>
              </div>
            </form>
          )}

          {/* Flows Table */}
          <section className="rounded-2xl border border-line bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-3 px-4">Flow</th>
                    <th className="py-3 px-4">Trigger</th>
                    <th className="py-3 px-4">Last run</th>
                    <th className="py-3 px-4 text-right">Runs · 7d</th>
                    <th className="py-3 px-4 text-right">Success</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 w-10" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
                  {filteredFlows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 px-4 text-center text-muted">
                        No automation flows match your filter.
                      </td>
                    </tr>
                  ) : (
                    filteredFlows.map((flow) => (
                      <tr
                        key={flow.id}
                        onClick={() => {
                          setSelectedFlowId(flow.id);
                          setSelectedStepId(
                            flow.steps.find((s) => s.kind === "ACTION")?.id ??
                              flow.steps[0]?.id ??
                              null
                          );
                          setRightPanelMode("inspector");
                          setShowAddStepPicker(false);
                        }}
                        className="hover:bg-subtle cursor-pointer transition-colors"
                      >
                        <td className="py-3.5 px-4">
                          <div className="font-medium text-ink">{flow.name}</div>
                          <div
                            className={`text-[12px] mt-0.5 ${
                              flow.status === "NEEDS_ATTENTION"
                                ? "text-warn"
                                : "text-muted"
                            }`}
                          >
                            {flow.subtitle ??
                              `Edited by ${flow.editedBy} · ${flow.steps.length} steps`}
                          </div>
                        </td>
                        <td className="py-3.5 px-4 font-mono text-body">
                          {flow.trigger}
                        </td>
                        <td className="py-3.5 px-4 text-muted">
                          {flow.lastTestRun
                            ? `${formatShortTime(flow.lastTestRun.ranAt)} · test`
                            : formatShortTime(flow.updatedAt)}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono text-ink">
                          {flow.runs7d}
                        </td>
                        <td className="py-3.5 px-4 text-right font-mono font-medium">
                          {flow.successRate === null ? (
                            <span className="text-faint">—</span>
                          ) : (
                            <span
                              className={
                                flow.successRate >= 95
                                  ? "text-good"
                                  : "text-warn"
                              }
                            >
                              {flow.successRate}%
                            </span>
                          )}
                        </td>
                        <td className="py-3.5 px-4">
                          <FlowStatusPill status={flow.status} />
                        </td>
                        <td
                          className="py-3.5 px-4 text-right whitespace-nowrap"
                          onClick={(e) => {
                            if (flow.status === "PENDING_APPROVAL") {
                              e.stopPropagation();
                            }
                          }}
                        >
                          {flow.status === "PENDING_APPROVAL" ? (
                            <button
                              type="button"
                              onClick={() => void handleApproveFlow(flow.id)}
                              disabled={busyKey === `approve-flow-${flow.id}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-good hover:bg-good/90 text-white text-[12px] font-medium disabled:opacity-50 transition-colors"
                            >
                              <CheckCircle2 className="h-3.5 w-3.5" />
                              {busyKey === `approve-flow-${flow.id}`
                                ? "Approving..."
                                : "Approve & Activate"}
                            </button>
                          ) : (
                            <ArrowRight className="h-4 w-4 inline-block text-faint" />
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>

          {/* Start from a template */}
          {!isReviewerOnly && (
          <section className="space-y-3">
            <div>
              <h2 className="text-sm font-medium text-ink">
                Start from a template
              </h2>
              <p className="text-[13px] text-muted">
                Pre-wired steps that follow the same maker-checker rules.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {templates.map((tpl) => (
                <div
                  key={tpl.id}
                  className="rounded-2xl border border-line bg-white p-4 flex flex-col justify-between gap-4 hover:border-line-strong transition-colors"
                >
                  <div className="space-y-2.5">
                    <div className="flex items-center justify-between">
                      <div className="h-8 w-8 rounded-lg bg-accent-soft text-accent flex items-center justify-center">
                        <Workflow className="h-4 w-4" />
                      </div>
                      <span className="text-[12px] font-medium text-muted">
                        {tpl.steps.length} steps
                      </span>
                    </div>
                    <div>
                      <div className="text-[14px] font-medium text-ink">
                        {tpl.name}
                      </div>
                      <p className="text-[13px] text-muted mt-1 leading-relaxed">
                        {tpl.description}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      void handleCreateFlow(tpl.name, tpl.trigger, tpl.id)
                    }
                    disabled={busyKey === "create-flow"}
                    className="inline-flex items-center gap-1 text-[13px] font-medium text-accent hover:text-accent-hover w-fit disabled:opacity-50"
                  >
                    Use template
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </section>
          )}
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 2B: VISUAL FLOW BUILDER VIEW                                   */}
      {/* ================================================================== */}
      {activeTab === "flows" && selectedFlow && (
        <div className="space-y-4">
          {/* Builder Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedFlowId(null);
                  setShowAddStepPicker(false);
                }}
                className="inline-flex items-center justify-center h-8 w-8 rounded-lg border border-line bg-white text-muted hover:text-ink hover:bg-subtle"
                title="Back to flows list"
              >
                <ArrowLeft className="h-4 w-4" />
              </button>
              <h2 className="text-[15px] font-medium text-ink">
                {selectedFlow.name}
              </h2>
              <FlowStatusPill status={selectedFlow.status} />
              <span className="text-[13px] text-muted">
                Edited {formatShortTime(selectedFlow.updatedAt)} by{" "}
                <span className="font-mono text-ink">{selectedFlow.editedBy}</span>
              </span>
            </div>

            <div className="flex items-center gap-2">
              {!isReviewerOnly && (
                <button
                  type="button"
                  onClick={() => void handleTestRunFlow(selectedFlow.id)}
                  disabled={busyKey === `test-run-${selectedFlow.id}`}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5 text-accent" />
                  {busyKey === `test-run-${selectedFlow.id}` ? "Running..." : "Test run"}
                </button>
              )}
              {selectedFlow.status === "PENDING_APPROVAL" ? (
                <button
                  type="button"
                  onClick={() => void handleApproveFlow(selectedFlow.id)}
                  disabled={busyKey === `approve-flow-${selectedFlow.id}`}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-good hover:bg-good/90 text-white text-[13px] font-medium disabled:opacity-50"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  {busyKey === `approve-flow-${selectedFlow.id}`
                    ? "Approving..."
                    : "Approve & Activate"}
                </button>
              ) : (
                !isReviewerOnly && (
                  <button
                    type="button"
                    onClick={() => void handleSubmitFlowForApproval(selectedFlow.id)}
                    disabled={busyKey === `submit-flow-${selectedFlow.id}`}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                  >
                    <Send className="h-3.5 w-3.5" />
                    {busyKey === `submit-flow-${selectedFlow.id}`
                      ? "Submitting..."
                      : "Submit for approval"}
                  </button>
                )
              )}
            </div>
          </div>

          {/* Builder Main Workspace: Left Dotted Canvas + Right Inspector / Test Run */}
          <div className="rounded-2xl border border-line bg-white overflow-hidden flex flex-col lg:flex-row min-h-[580px]">
            {/* Left Dotted Canvas */}
            <div
              className="flex-1 relative overflow-auto p-6 bg-white"
              style={{
                backgroundImage: "radial-gradient(#D0D5DD 1px, transparent 1px)",
                backgroundSize: "16px 16px",
              }}
            >
              {/* Floating Canvas Toolbar */}
              <div className="inline-flex items-center gap-1 rounded-lg border border-line bg-white p-1 mb-6 sticky top-0 left-0 z-10">
                {!isReviewerOnly && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowAddStepPicker((v) => !v)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-accent-soft text-accent hover:bg-accent-line/40 text-[13px] font-medium"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add step
                    </button>
                    <div className="h-4 w-px bg-line mx-1" />
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setCanvasZoom((z) => Math.max(75, z - 10))}
                  className="p-1 rounded hover:bg-subtle text-muted"
                  title="Zoom out"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="font-mono text-[12px] text-body px-1">
                  {canvasZoom}%
                </span>
                <button
                  type="button"
                  onClick={() => setCanvasZoom((z) => Math.min(120, z + 10))}
                  className="p-1 rounded hover:bg-subtle text-muted"
                  title="Zoom in"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setCanvasZoom(100)}
                  className="p-1 rounded hover:bg-subtle text-muted"
                  title="Reset zoom"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                </button>
              </div>

              {/* Connected Vertical Step Graph */}
              <div
                className="flex flex-col items-center pb-12 origin-top transition-transform"
                style={{ transform: `scale(${canvasZoom / 100})` }}
              >
                {selectedFlow.steps.map((step, idx) => {
                  const isSelected =
                    selectedStep?.id === step.id &&
                    rightPanelMode === "inspector" &&
                    !showAddStepPicker;
                  const testStepResult =
                    rightPanelMode === "test-run"
                      ? selectedFlow.lastTestRun?.stepResults.find(
                          (r) => r.stepId === step.id
                        )
                      : undefined;
                  const isTestPassed = Boolean(
                    testStepResult &&
                      (testStepResult.status === "PASSED" ||
                        testStepResult.status === "BRANCHED")
                  );
                  const invalidBranch =
                    step.kind === "VALIDATE"
                      ? step.branches?.find(
                          (b) => b.label.toLowerCase() === "invalid"
                        )
                      : undefined;
                  const conditionBranches =
                    step.kind === "CONDITION" && step.branches && step.branches.length >= 2
                      ? step.branches
                      : undefined;

                  return (
                    <React.Fragment key={step.id}>
                      {/* Connector from previous node */}
                      {idx > 0 && (
                        <div className="flex flex-col items-center">
                          {selectedFlow.steps[idx - 1]?.kind === "VALIDATE" && (
                            <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-good-soft text-good mb-0.5">
                              valid
                            </span>
                          )}
                          <div
                            className={`w-px h-7 ${
                              isTestPassed ? "bg-good" : "bg-line-strong"
                            }`}
                          />
                        </div>
                      )}

                      {/* Node Row (with optional side branch for VALIDATE) */}
                      <div className="relative flex items-center justify-center">
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedStepId(step.id);
                            setShowAddStepPicker(false);
                            setRightPanelMode("inspector");
                          }}
                          className={`relative w-[270px] text-left rounded-2xl border bg-white px-4 py-3 transition-all ${
                            isSelected
                              ? "border-accent ring-2 ring-accent/20"
                              : isTestPassed
                              ? "border-good/60"
                              : "border-line hover:border-line-strong"
                          }`}
                        >
                          {isTestPassed && (
                            <span className="absolute -top-2 -right-2 h-5 w-5 rounded-full bg-good text-white flex items-center justify-center">
                              <Check className="h-3 w-3" />
                            </span>
                          )}
                          <div className="flex items-start gap-3">
                            <StepKindIcon kind={step.kind} />
                            <div className="min-w-0">
                              <div className="text-[11px] font-medium text-muted">
                                {step.kind}
                              </div>
                              <div className="text-[14px] font-medium text-ink truncate">
                                {step.title}
                              </div>
                              <div className="text-[12px] font-mono text-muted truncate mt-0.5">
                                {step.subtitle}
                              </div>
                            </div>
                          </div>
                        </button>

                        {/* Side Invalid Branch for VALIDATE */}
                        {invalidBranch && (
                          <div className="hidden md:flex items-center absolute left-full ml-1">
                            <div className="flex flex-col items-center px-2">
                              <span className="text-[11px] font-medium text-bad mb-0.5">
                                invalid
                              </span>
                              <div className="w-10 h-px bg-line-strong" />
                            </div>
                            <div
                              className={`w-[210px] rounded-2xl border bg-white px-3.5 py-2.5 ${
                                rightPanelMode === "test-run"
                                  ? "border-line opacity-55"
                                  : "border-line"
                              }`}
                            >
                              <div className="flex items-start gap-2.5">
                                <div className="h-7 w-7 rounded-lg bg-bad-soft text-bad flex items-center justify-center shrink-0">
                                  <AlertCircle className="h-3.5 w-3.5" />
                                </div>
                                <div className="min-w-0">
                                  <div className="text-[11px] font-medium text-muted">
                                    END
                                  </div>
                                  <div className="text-[13px] font-medium text-ink truncate">
                                    {invalidBranch.target}
                                  </div>
                                  <div className="text-[12px] text-muted truncate">
                                    return count in batch
                                  </div>
                                </div>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Split Branches for CONDITION */}
                      {conditionBranches && (
                        <div className="flex flex-col items-center w-full max-w-[540px]">
                          <div className="w-px h-5 bg-line-strong" />
                          <div className="w-[300px] h-px bg-line-strong" />
                          <div className="grid grid-cols-2 gap-6 w-full mt-0">
                            {conditionBranches.slice(0, 2).map((br, bIdx) => {
                              const isYes = br.label.toLowerCase() === "yes";
                              const testBranchActive =
                                rightPanelMode === "test-run" &&
                                testStepResult?.summary
                                  .toLowerCase()
                                  .includes(br.target.toLowerCase());
                              return (
                                <div
                                  key={`${step.id}-br-${bIdx}`}
                                  className="flex flex-col items-center"
                                >
                                  <div
                                    className={`w-px h-4 ${
                                      testBranchActive ? "bg-good" : "bg-line-strong"
                                    }`}
                                  />
                                  <span
                                    className={`text-[11px] font-medium px-2 py-0.5 rounded-full mb-1.5 ${
                                      isYes
                                        ? "bg-good-soft text-good"
                                        : "bg-bad-soft text-bad"
                                    }`}
                                  >
                                    {br.label}
                                  </span>
                                  <div
                                    className={`relative w-full max-w-[235px] rounded-2xl border bg-white px-3.5 py-2.5 ${
                                      testBranchActive
                                        ? "border-good/70"
                                        : rightPanelMode === "test-run"
                                        ? "border-line opacity-60"
                                        : "border-line"
                                    }`}
                                  >
                                    {testBranchActive && (
                                      <span className="absolute -top-2 -right-2 h-5 w-5 rounded-full bg-good text-white flex items-center justify-center">
                                        <Check className="h-3 w-3" />
                                      </span>
                                    )}
                                    <div className="flex items-start gap-2.5">
                                      <div
                                        className={`h-7 w-7 rounded-lg flex items-center justify-center shrink-0 ${
                                          isYes
                                            ? "bg-good-soft text-good"
                                            : "bg-bad-soft text-bad"
                                        }`}
                                      >
                                        {isYes ? (
                                          <Play className="h-3.5 w-3.5" />
                                        ) : (
                                          <AlertCircle className="h-3.5 w-3.5" />
                                        )}
                                      </div>
                                      <div className="min-w-0">
                                        <div className="text-[11px] font-medium text-muted">
                                          Action
                                        </div>
                                        <div className="text-[13px] font-medium text-ink truncate">
                                          {br.target}
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </React.Fragment>
                  );
                })}

                {/* Bottom Join + Add Step Button */}
                {!isReviewerOnly && (
                  <>
                    <div className="w-px h-6 bg-line-strong" />
                    <button
                      type="button"
                      onClick={() => setShowAddStepPicker((v) => !v)}
                      className={`h-8 w-8 rounded-full border flex items-center justify-center transition-colors ${
                        showAddStepPicker
                          ? "bg-accent border-accent text-white"
                          : "bg-white border-line-strong text-muted hover:border-accent hover:text-accent"
                      }`}
                      title="Add step"
                    >
                      <Plus className="h-4 w-4" />
                    </button>
                  </>
                )}
              </div>

              {/* Floating Add Step Picker Popover */}
              {!isReviewerOnly && showAddStepPicker && (
                <div className="absolute right-6 bottom-6 z-20 w-[300px] rounded-2xl border border-line bg-white shadow-lg overflow-hidden">
                  <div className="p-3 border-b border-line flex items-center gap-2">
                    <Search className="h-3.5 w-3.5 text-faint shrink-0" />
                    <input
                      type="text"
                      value={addStepQuery}
                      onChange={(e) => setAddStepQuery(e.target.value)}
                      placeholder="Add a step after both branches"
                      autoFocus
                      className="flex-1 text-[13px] text-ink placeholder:text-muted focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setShowAddStepPicker(false)}
                      className="text-faint hover:text-ink"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="max-h-[340px] overflow-y-auto p-2 space-y-3">
                    {(["NOTIFY", "LOGIC", "RECONCILE"] as const).map((cat) => {
                      const items = filteredCatalog.filter((i) => i.category === cat);
                      if (!items.length) return null;
                      return (
                        <div key={cat} className="space-y-1">
                          <div className="px-2 text-[11px] font-medium text-faint">
                            {cat}
                          </div>
                          {items.map((item) => (
                            <button
                              key={item.id}
                              type="button"
                              onClick={() => void handleAddStepToFlow(item)}
                              disabled={busyKey === `add-step-${item.id}`}
                              className="w-full text-left px-2.5 py-2 rounded-lg hover:bg-accent-soft flex items-start gap-2.5 transition-colors group"
                            >
                              <div className="h-7 w-7 rounded-md bg-subtle group-hover:bg-white border border-line flex items-center justify-center text-body group-hover:text-accent shrink-0">
                                {item.id === "send-webhook" ? (
                                  <Bell className="h-3.5 w-3.5" />
                                ) : item.id === "email-reviewer" ? (
                                  <Mail className="h-3.5 w-3.5" />
                                ) : item.id === "condition-branch" ? (
                                  <GitBranch className="h-3.5 w-3.5" />
                                ) : item.id === "wait-approval" ? (
                                  <Clock className="h-3.5 w-3.5" />
                                ) : (
                                  <Sparkles className="h-3.5 w-3.5" />
                                )}
                              </div>
                              <div className="min-w-0">
                                <div className="text-[13px] font-medium text-ink group-hover:text-accent">
                                  {item.title}
                                </div>
                                <div className="text-[12px] text-muted">
                                  {item.description}
                                </div>
                              </div>
                            </button>
                          ))}
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Right Inspector / Add Step Hint / Test Run Trace Panel */}
            <aside className="w-full lg:w-[330px] border-t lg:border-t-0 lg:border-l border-line bg-white p-5 shrink-0 flex flex-col justify-between gap-5">
              {showAddStepPicker ? (
                <div className="space-y-4">
                  <div className="text-sm font-medium text-ink">
                    Nothing selected
                  </div>
                  <p className="text-[13px] text-muted leading-relaxed">
                    Pick a step from the list to append to{" "}
                    <span className="font-medium text-ink">{selectedFlow.name}</span>.
                    Both branches will continue into the new step.
                  </p>
                  <div className="pt-2 border-t border-line space-y-2 text-[13px] text-muted">
                    <div className="flex items-center justify-between">
                      <span>Move through steps</span>
                      <span className="font-mono text-[12px] px-2 py-0.5 rounded-full bg-sunken text-body">
                        ↑ ↓
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Add selected step</span>
                      <span className="font-mono text-[12px] px-2 py-0.5 rounded-full bg-sunken text-body">
                        ↵
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span>Close the list</span>
                      <span className="font-mono text-[12px] px-2 py-0.5 rounded-full bg-sunken text-body">
                        Esc
                      </span>
                    </div>
                  </div>
                </div>
              ) : rightPanelMode === "test-run" && selectedFlow.lastTestRun ? (
                <div className="space-y-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-sm font-medium text-ink">
                          Test run #{Math.max(1, selectedFlow.runs7d)}
                        </span>
                        <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
                          Passed
                        </span>
                      </div>
                      <div className="text-[12px] text-muted mt-0.5 font-mono">
                        {formatShortTime(selectedFlow.lastTestRun.ranAt)} ·{" "}
                        {selectedFlow.lastTestRun.durationMs} ms ·{" "}
                        {selectedFlow.lastTestRun.recordCount} record(s)
                      </div>
                    </div>
                  </div>

                  {/* Step-by-step trace timeline */}
                  <div className="space-y-3 border-t border-line pt-3">
                    {selectedFlow.lastTestRun.stepResults.map((sr, sIdx) => (
                      <div
                        key={`${sr.stepId}-${sIdx}`}
                        className="flex items-start justify-between gap-2 text-[13px]"
                      >
                        <div className="flex items-start gap-2.5 min-w-0">
                          <span
                            className={`h-2 w-2 rounded-full mt-1.5 shrink-0 ${
                              sr.status === "SKIPPED"
                                ? "bg-faint"
                                : "bg-good"
                            }`}
                          />
                          <div className="min-w-0">
                            <div className="font-medium text-ink">
                              {sr.title}
                            </div>
                            <div className="text-[12px] text-muted mt-0.5 leading-snug">
                              {sr.summary}
                            </div>
                          </div>
                        </div>
                        <span className="font-mono text-[12px] text-faint shrink-0">
                          {Math.max(1, Math.round(selectedFlow.lastTestRun!.durationMs / Math.max(1, selectedFlow.lastTestRun!.stepResults.length)))} ms
                        </span>
                      </div>
                    ))}
                  </div>

                  {/* Sandbox-only callout */}
                  <div className="rounded-lg border border-warn-line bg-warn-soft p-3 text-[13px] text-warn leading-relaxed">
                    Test runs write to the sandbox only. Production ledgers and cases are never mutated during dry runs.
                  </div>

                  <div className="flex items-center gap-2 pt-1">
                    {!isReviewerOnly && (
                      <button
                        type="button"
                        onClick={() => void handleTestRunFlow(selectedFlow.id)}
                        disabled={busyKey === `test-run-${selectedFlow.id}`}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle disabled:opacity-50"
                      >
                        <RotateCcw className="h-3.5 w-3.5 text-muted" />
                        Run again
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleDownloadTestLog(selectedFlow)}
                      className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg border border-line-strong bg-white text-[13px] font-medium text-ink hover:bg-subtle"
                    >
                      <Download className="h-3.5 w-3.5 text-muted" />
                      Download log
                    </button>
                  </div>
                </div>
              ) : selectedStep ? (
                <div className="space-y-4">
                  {/* Step Header */}
                  <div className="flex items-start gap-2.5 pb-3 border-b border-line">
                    <StepKindIcon kind={selectedStep.kind} />
                    <div className="min-w-0">
                      <div className="text-[14px] font-medium text-ink truncate">
                        {selectedStep.title}
                      </div>
                      <div className="text-[12px] text-muted">
                        Step{" "}
                        {selectedFlow.steps.findIndex((s) => s.id === selectedStep.id) + 1}{" "}
                        of {selectedFlow.steps.length} · {selectedStep.kind}
                      </div>
                    </div>
                  </div>

                  {/* Step Name */}
                  <div>
                    <label className="block text-[12px] font-medium text-muted mb-1">
                      Step name
                    </label>
                    <input
                      type="text"
                      value={inspectorStepTitle}
                      onChange={(e) => setInspectorStepTitle(e.target.value)}
                      className="w-full rounded-lg border border-line-strong px-3 py-2 text-[13px] text-ink focus:outline-none focus:border-accent"
                    />
                  </div>

                  {/* Matching Tiers (for ACTION / match steps) */}
                  {selectedStep.kind === "ACTION" && (
                    <>
                      <div className="space-y-2">
                        <div className="text-[12px] font-medium text-muted">
                          Matching tiers
                        </div>
                        {[
                          { key: "tier1", label: "Tier 1: multi-invoice split" },
                          { key: "tier2", label: "Tier 2: exact amount + payer" },
                          { key: "tier3", label: "Tier 3: fuzzy reference" },
                          { key: "tier4", label: "Tier 4: PPh 23 (2%) deduction" },
                        ].map((tier) => (
                          <label
                            key={tier.key}
                            className="flex items-center gap-2 text-[13px] text-ink cursor-pointer"
                          >
                            <input
                              type="checkbox"
                              checked={Boolean(inspectorTiers[tier.key])}
                              onChange={(e) =>
                                setInspectorTiers((prev) => ({
                                  ...prev,
                                  [tier.key]: e.target.checked,
                                }))
                              }
                              className="rounded border-line-strong text-accent focus:ring-accent"
                            />
                            <span>{tier.label}</span>
                          </label>
                        ))}
                      </div>

                      <div>
                        <label className="block text-[12px] font-medium text-muted mb-1">
                          Amount tolerance
                        </label>
                        <select
                          value={inspectorTolerance}
                          onChange={(e) => setInspectorTolerance(e.target.value)}
                          className="w-full rounded-lg border border-line-strong px-3 py-2 text-[13px] text-ink bg-white focus:outline-none focus:border-accent"
                        >
                          <option value="Rp0 · from tenant policy">
                            Rp0 · from tenant policy
                          </option>
                          <option value="Rp1.000 · rounding buffer">
                            Rp1.000 · rounding buffer
                          </option>
                          <option value="Rp10.000 · admin fee tolerance">
                            Rp10.000 · admin fee tolerance
                          </option>
                        </select>
                      </div>

                      <div>
                        <label className="block text-[12px] font-medium text-muted mb-1">
                          If no candidate
                        </label>
                        <select
                          value={inspectorNoCandidate}
                          onChange={(e) => setInspectorNoCandidate(e.target.value)}
                          className="w-full rounded-lg border border-line-strong px-3 py-2 text-[13px] text-ink bg-white focus:outline-none focus:border-accent"
                        >
                          <option value="Open exception case">Open exception case</option>
                          <option value="Quarantine record">Quarantine record</option>
                          <option value="Send signed webhook">Send signed webhook</option>
                        </select>
                      </div>
                    </>
                  )}

                  {!isReviewerOnly && (
                    <button
                      type="button"
                      onClick={() => void handleSaveStepEdit()}
                      disabled={busyKey === "save-step"}
                      className="w-full py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                    >
                      {busyKey === "save-step" ? "Saving..." : "Save step changes"}
                    </button>
                  )}

                  {/* Last Test Output Card */}
                  {selectedFlow.lastTestRun && (
                    <div className="rounded-lg border border-line bg-subtle p-3 space-y-2 text-[13px]">
                      <div className="flex items-center justify-between">
                        <span className="font-medium text-ink">
                          Last test output
                        </span>
                        <span className="inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium bg-good-soft text-good">
                          Passed
                        </span>
                      </div>
                      <div className="space-y-1 text-[12px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted">Records</span>
                          <span className="font-mono text-ink">
                            {selectedFlow.lastTestRun.recordCount} evaluated
                          </span>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-muted">Steps</span>
                          <span className="font-mono text-ink">
                            {selectedFlow.lastTestRun.passedSteps}/
                            {selectedFlow.lastTestRun.totalSteps} passed
                          </span>
                        </div>
                        <div className="pt-1 text-muted leading-snug">
                          {selectedFlow.lastTestRun.finalOutcome}
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="text-[13px] text-muted">
                  Click a node on the canvas to inspect its configuration.
                </div>
              )}
            </aside>
          </div>

          {/* Bottom Test Run Summary Strip */}
          <div className="rounded-2xl border border-line bg-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-[13px]">
            <div className="flex items-center gap-2 text-muted">
              <Clock className="h-3.5 w-3.5 text-faint shrink-0" />
              {selectedFlow.lastTestRun ? (
                <span>
                  Test run · {formatShortTime(selectedFlow.lastTestRun.ranAt)} ·{" "}
                  {selectedFlow.lastTestRun.recordCount} record(s) ·{" "}
                  {selectedFlow.lastTestRun.passedSteps} of{" "}
                  {selectedFlow.lastTestRun.totalSteps} steps ran ·{" "}
                  {selectedFlow.lastTestRun.durationMs} ms ·{" "}
                  <span className="text-ink font-medium">
                    {selectedFlow.lastTestRun.finalOutcome}
                  </span>
                </span>
              ) : (
                <span>No sandbox test run recorded yet for this flow.</span>
              )}
            </div>
            {(selectedFlow.lastTestRun || !isReviewerOnly) && (
              <button
                type="button"
                onClick={() => {
                  if (selectedFlow.lastTestRun) {
                    setShowAddStepPicker(false);
                    setRightPanelMode("test-run");
                  } else {
                    void handleTestRunFlow(selectedFlow.id);
                  }
                }}
                className="text-[13px] font-medium text-accent hover:text-accent-hover"
              >
                {selectedFlow.lastTestRun ? "View run" : "Run test now"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 3: INTEGRATION APPS & ASYNC BACKGROUND JOBS                    */}
      {/* ================================================================== */}
      {!isReviewerOnly && activeTab === "apps" && (
        <div className="space-y-6">
          {/* One-Time API Key Reveal Banner */}
          {oneTimeSecret && (
            <div className="rounded-2xl border border-good-line bg-good-soft p-4 space-y-2">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 text-good font-medium text-[13px]">
                  <KeyRound className="h-4 w-4" />
                  One-time API key revealed for &ldquo;{oneTimeSecret.appName}&rdquo;
                </div>
                <button
                  type="button"
                  onClick={() => void handleCopy(oneTimeSecret.secret, "secret")}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-good text-white text-[13px] font-medium hover:bg-good/90"
                >
                  {copiedSecret ? (
                    <Check className="h-3.5 w-3.5" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                  {copiedSecret ? "Copied" : "Copy key"}
                </button>
              </div>
              <div className="font-mono text-[13px] bg-white border border-good-line rounded-lg px-3 py-2 text-ink break-all">
                {oneTimeSecret.secret}
              </div>
              <p className="text-[12px] text-good">
                Save this secret immediately. Only a SHA-256 hash is persisted on the server.
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
            {/* Create App Form */}
            <form
              onSubmit={handleCreateApp}
              className="xl:col-span-4 rounded-2xl border border-line bg-white p-5 space-y-3.5"
            >
              <div>
                <h3 className="text-sm font-medium text-ink">
                  Create integration app
                </h3>
                <p className="text-[13px] text-muted mt-0.5">
                  Issues a scoped one-time Bearer key.
                </p>
              </div>
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1">
                  App name
                </label>
                <input
                  type="text"
                  value={appName}
                  onChange={(e) => setAppName(e.target.value)}
                  className="w-full rounded-lg border border-line-strong px-3 py-2 text-[13px] text-ink focus:outline-none focus:border-accent"
                  required
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1">
                  Allowed source namespaces
                </label>
                <input
                  type="text"
                  value={appNamespaces}
                  onChange={(e) => setAppNamespaces(e.target.value)}
                  className="w-full rounded-lg border border-line-strong px-3 py-2 text-[13px] font-mono text-ink focus:outline-none focus:border-accent"
                  required
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1">
                  Scopes
                </label>
                <input
                  type="text"
                  value={appScopes}
                  onChange={(e) => setAppScopes(e.target.value)}
                  className="w-full rounded-lg border border-line-strong px-3 py-2 text-[13px] font-mono text-ink focus:outline-none focus:border-accent"
                  required
                />
              </div>
              <button
                type="submit"
                disabled={busyKey === "create-app"}
                className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
              >
                <KeyRound className="h-3.5 w-3.5" />
                {busyKey === "create-app" ? "Creating..." : "Create app & issue key"}
              </button>
            </form>

            {/* Integration Apps Table */}
            <section className="xl:col-span-8 rounded-2xl border border-line bg-white overflow-hidden">
              <div className="px-5 py-3.5 border-b border-line bg-subtle flex items-center justify-between">
                <h3 className="text-[13px] font-medium text-muted">
                  Integration Apps ({state?.apps.length ?? 0})
                </h3>
                <span className="text-[13px] text-muted">
                  Admin activates to PRODUCTION
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[12px] font-medium text-muted">
                      <th className="py-2.5 px-4">App</th>
                      <th className="py-2.5 px-4">Namespaces &amp; Scopes</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {!state?.apps.length ? (
                      <tr>
                        <td colSpan={4} className="py-8 px-4 text-center text-muted">
                          No integration apps yet. Create one on the left.
                        </td>
                      </tr>
                    ) : (
                      state.apps.map((app) => {
                        const appState = app.state ?? app.status;
                        const isRevoked =
                          appState === "REVOKED" || Boolean(app.revokedAt);
                        const isProd =
                          appState === "PRODUCTION_ACTIVE" ||
                          appState === "ACTIVE" ||
                          appState === "PRODUCTION";
                        const isActive =
                          !isRevoked &&
                          (appState === "SANDBOX_ACTIVE" ||
                            appState === "PRODUCTION_ACTIVE" ||
                            appState === "ACTIVE" ||
                            appState === "PRODUCTION");
                        return (
                          <tr key={app.id} className="hover:bg-subtle">
                            <td className="py-3 px-4">
                              <div className="font-medium text-ink">
                                {app.name}
                              </div>
                              <div className="text-[12px] font-mono text-muted">
                                {app.id} {app.keyPrefix ? `· ${app.keyPrefix}...` : ""}
                              </div>
                            </td>
                            <td className="py-3 px-4 space-y-1">
                              <div className="flex flex-wrap gap-1">
                                {app.sourceNamespaces.map((ns) => (
                                  <span
                                    key={ns}
                                    className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-sunken text-body"
                                  >
                                    {ns}
                                  </span>
                                ))}
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {app.scopes.map((sc) => (
                                  <span
                                    key={sc}
                                    className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-accent-soft text-accent"
                                  >
                                    {sc}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="py-3 px-4">
                              <span
                                className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${
                                  isRevoked
                                    ? "bg-bad-soft text-bad"
                                    : isProd
                                    ? "bg-good-soft text-good"
                                    : appState === "SANDBOX_ACTIVE"
                                    ? "bg-accent-soft text-accent"
                                    : "bg-warn-soft text-warn"
                                }`}
                              >
                                {appState}
                              </span>
                            </td>
                            <td className="py-3 px-4 text-right">
                              {!isRevoked ? (
                                <div className="inline-flex items-center gap-1.5">
                                  {!isProd && (
                                    <button
                                      type="button"
                                      onClick={() => void handleActivateApp(app.id)}
                                      disabled={busyKey === `activate-${app.id}`}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[12px] font-medium disabled:opacity-50"
                                    >
                                      <ShieldCheck className="h-3.5 w-3.5" />
                                      Activate Prod
                                    </button>
                                  )}
                                  {isActive && (
                                    <button
                                      type="button"
                                      onClick={() => void handleRotateAppKey(app)}
                                      disabled={busyKey === `rotate-${app.id}`}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line-strong bg-white text-ink hover:bg-subtle text-[12px] font-medium disabled:opacity-50"
                                    >
                                      <KeyRound className="h-3.5 w-3.5 text-muted" />
                                      {busyKey === `rotate-${app.id}`
                                        ? "Rotating..."
                                        : "Rotate key"}
                                    </button>
                                  )}
                                  {confirmRevokeAppId === app.id ? (
                                    <>
                                      <button
                                        type="button"
                                        onClick={() => void handleRevokeApp(app.id)}
                                        disabled={busyKey === `revoke-${app.id}`}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-bad hover:bg-bad text-white text-[12px] font-medium disabled:opacity-50"
                                      >
                                        Confirm revoke
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => setConfirmRevokeAppId(null)}
                                        disabled={busyKey === `revoke-${app.id}`}
                                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line-strong bg-white text-body hover:bg-subtle text-[12px] font-medium disabled:opacity-50"
                                      >
                                        Cancel
                                      </button>
                                    </>
                                  ) : (
                                    <button
                                      type="button"
                                      onClick={() => setConfirmRevokeAppId(app.id)}
                                      disabled={busyKey === `revoke-${app.id}`}
                                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line-strong bg-white text-bad hover:bg-bad-soft text-[12px] font-medium disabled:opacity-50"
                                    >
                                      <Trash2 className="h-3.5 w-3.5" />
                                      Revoke
                                    </button>
                                  )}
                                </div>
                              ) : (
                                <span className="text-muted">Revoked</span>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>

          {/* Async Background Jobs & Outbox Queue */}
          <section className="rounded-2xl border border-line bg-white overflow-hidden">
            <div className="px-5 py-3.5 border-b border-line bg-subtle flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2">
                <Activity className="h-4 w-4 text-accent" />
                <h3 className="text-[13px] font-medium text-muted">
                  Async Background Jobs ({jobsState?.jobs.length ?? 0})
                </h3>
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[12px] font-mono">
                <span className="px-2 py-0.5 rounded-full bg-good-soft text-good">
                  COMPLETED: {jobsState?.stats.completed ?? 0}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-accent-soft text-accent">
                  QUEUED: {jobsState?.stats.queued ?? 0}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-warn-soft text-warn">
                  RETRYING: {jobsState?.stats.retrying ?? 0}
                </span>
                <span className="px-2 py-0.5 rounded-full bg-bad-soft text-bad">
                  DEAD_LETTER: {jobsState?.stats.deadLetter ?? 0}
                </span>
              </div>
            </div>

            {jobsError && (
              <div className="px-5 py-3 bg-bad-soft border-b border-bad-line text-[13px] text-bad">
                Could not fetch async jobs queue: <span className="font-mono">{jobsError}</span>
              </div>
            )}

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-line text-[12px] font-medium text-muted">
                    <th className="py-2.5 px-4">Job ID</th>
                    <th className="py-2.5 px-4">Type</th>
                    <th className="py-2.5 px-4">Status</th>
                    <th className="py-2.5 px-4">Attempts</th>
                    <th className="py-2.5 px-4">Response / Error</th>
                    <th className="py-2.5 px-4 text-right">Updated</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line text-[13px]">
                  {!jobsState?.jobs.length ? (
                    <tr>
                      <td colSpan={6} className="py-8 px-4 text-center text-muted">
                        No async background jobs recorded for {demoEnv} yet.
                      </td>
                    </tr>
                  ) : (
                    jobsState.jobs.map((job: BackgroundJob) => {
                      const statusClass =
                        job.status === "COMPLETED"
                          ? "bg-good-soft text-good"
                          : job.status === "DEAD_LETTER"
                          ? "bg-bad-soft text-bad"
                          : job.status === "RETRYING"
                          ? "bg-warn-soft text-warn"
                          : "bg-accent-soft text-accent";
                      return (
                        <tr key={job.id} className="hover:bg-subtle">
                          <td className="py-3 px-4 font-mono font-medium text-ink">
                            {job.id}
                          </td>
                          <td className="py-3 px-4 font-mono text-body">
                            {formatEnumLabel(job.type)}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${statusClass}`}
                            >
                              {formatEnumLabel(job.status)}
                            </span>
                          </td>
                          <td className="py-3 px-4 font-mono text-muted">
                            {job.attempts} / {job.maxAttempts}
                          </td>
                          <td className="py-3 px-4 font-mono text-[12px] text-muted max-w-xs truncate">
                            {job.lastError ? (
                              <span className="text-bad">{job.lastError}</span>
                            ) : job.responseCode ? (
                              `HTTP ${job.responseCode}`
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono text-[12px] text-muted">
                            {formatJakartaTime(job.updatedAt)}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      )}

      {/* ================================================================== */}
      {/* TAB 4: WEBHOOKS                                                    */}
      {/* ================================================================== */}
      {!isReviewerOnly && activeTab === "webhooks" && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
          {/* Left: Register + Subscriptions */}
          <div className="xl:col-span-5 rounded-2xl border border-line bg-white p-5 space-y-4">
            <div className="flex items-center gap-2">
              <Webhook className="h-4 w-4 text-accent" />
              <h3 className="text-sm font-medium text-ink">
                Register signed webhook (HTTPS only)
              </h3>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1">
                  Endpoint URL (HTTPS required)
                </label>
                <input
                  type="text"
                  value={webhookUrl}
                  onChange={(e) => setWebhookUrl(e.target.value)}
                  className="w-full rounded-lg border border-line-strong px-3 py-2 text-[13px] font-mono text-ink focus:outline-none focus:border-accent"
                />
              </div>
              <div>
                <label className="block text-[12px] font-medium text-muted mb-1.5">
                  Event types
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 rounded-lg border border-line bg-subtle p-2.5">
                  {CANONICAL_WEBHOOK_EVENTS.map((ev) => (
                    <label
                      key={ev}
                      className="inline-flex items-center gap-2 text-[12px] font-mono text-ink cursor-pointer select-none"
                    >
                      <input
                        type="checkbox"
                        checked={selectedWebhookEvents.includes(ev)}
                        onChange={() => toggleWebhookEvent(ev)}
                        className="h-3.5 w-3.5 rounded border-line-strong text-accent focus:ring-accent"
                      />
                      <span className="truncate">{ev}</span>
                    </label>
                  ))}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void registerWebhook(webhookUrl)}
                  disabled={busyKey === "create-webhook"}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-accent hover:bg-accent-hover text-white text-[13px] font-medium disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" />
                  Register HTTPS webhook
                </button>
                <button
                  type="button"
                  onClick={() =>
                    void registerWebhook("http://169.254.169.254/latest/meta-data")
                  }
                  disabled={busyKey === "create-webhook"}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-bad-line bg-bad-soft text-bad hover:bg-bad-soft text-[13px] font-medium disabled:opacity-50"
                >
                  <ShieldAlert className="h-3.5 w-3.5" />
                  Test Anti-SSRF (422)
                </button>
              </div>
            </div>

            {oneTimeWebhookSecret && (
              <div className="rounded-lg border border-accent-line bg-accent-soft p-3 text-[13px] space-y-1">
                <div className="font-medium text-accent">
                  One-time webhook signing secret
                </div>
                <div className="font-mono text-ink break-all">
                  {oneTimeWebhookSecret}
                </div>
              </div>
            )}

            <div className="space-y-2 pt-2 border-t border-line">
              <div className="text-[13px] font-medium text-ink">
                Active subscriptions ({state?.webhooks.length ?? 0})
              </div>
              {!state?.webhooks.length ? (
                <div className="text-[13px] text-muted">
                  No webhooks registered yet.
                </div>
              ) : (
                state.webhooks.map((wh) => (
                  <div
                    key={wh.id}
                    className="rounded-lg border border-line bg-subtle p-3 text-[13px] flex items-center justify-between gap-3"
                  >
                    <div className="min-w-0">
                      <div className="font-mono font-medium text-ink truncate">
                        {wh.url}
                      </div>
                      <div className="text-[12px] text-muted font-mono truncate">
                        {wh.eventTypes.join(", ")}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleTestWebhook(wh.id)}
                      disabled={busyKey === `test-wh-${wh.id}`}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-[12px] font-medium disabled:opacity-50 shrink-0"
                    >
                      <Send className="h-3 w-3" />
                      Send signed test
                    </button>
                  </div>
                ))
              )}
            </div>
          </div>

          {/* Right: Signed Test Output + Delivery Log */}
          <div className="xl:col-span-7 space-y-4">
            {lastTestEvent && (
              <div className="rounded-2xl border border-line bg-white p-4 space-y-2.5">
                <div className="text-[13px] font-medium text-ink">
                  Last signed webhook event (HMAC-SHA256)
                </div>
                <div className="rounded-lg border border-line bg-subtle p-3 font-code text-[12px] overflow-x-auto">
                  {renderColoredJson({
                    headers: lastTestEvent.headers,
                    payload: lastTestEvent.payload,
                  })}
                </div>
              </div>
            )}

            <section className="rounded-2xl border border-line bg-white overflow-hidden">
              <div className="px-5 py-3.5 border-b border-line bg-subtle">
                <h3 className="text-[13px] font-medium text-muted">
                  Webhook Delivery Log ({state?.deliveries.length ?? 0})
                </h3>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-line text-[12px] font-medium text-muted">
                      <th className="py-2.5 px-4">Delivery</th>
                      <th className="py-2.5 px-4">Event</th>
                      <th className="py-2.5 px-4">Status</th>
                      <th className="py-2.5 px-4 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line text-[13px]">
                    {!state?.deliveries.length ? (
                      <tr>
                        <td colSpan={4} className="py-8 px-4 text-center text-muted">
                          No webhook deliveries yet. Click &ldquo;Send signed test&rdquo; on a subscription.
                        </td>
                      </tr>
                    ) : (
                      state.deliveries.map((del) => (
                        <tr key={del.id} className="hover:bg-subtle">
                          <td className="py-3 px-4 font-mono">
                            <div className="font-medium text-ink">{del.id}</div>
                            {del.createdAt && (
                              <div className="text-[12px] font-sans text-muted">
                                {formatJakartaTime(del.createdAt)}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono text-body">
                            {del.eventType}
                            {del.signatureHeader && (
                              <div className="text-[11px] text-accent truncate max-w-[200px]">
                                sig: {del.signatureHeader}
                              </div>
                            )}
                          </td>
                          <td className="py-3 px-4">
                            <span
                              className={`inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium ${
                                del.status === "DELIVERED" || del.status === "REDRIVEN"
                                  ? "bg-good-soft text-good"
                                  : del.status === "FAILED"
                                  ? "bg-bad-soft text-bad"
                                  : "bg-warn-soft text-warn"
                              }`}
                            >
                              {del.status}
                            </span>
                            {del.httpStatus != null && (
                              <span className="ml-1.5 text-[12px] font-mono text-muted">
                                HTTP {del.httpStatus}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => void handleRedrive(del.id)}
                              disabled={busyKey === `redrive-${del.id}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-line-strong bg-white text-ink hover:bg-subtle text-[12px] font-medium disabled:opacity-50"
                            >
                              <RotateCcw className="h-3 w-3 text-muted" />
                              Redrive
                            </button>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        </div>
      )}
        </>
      )}
    </div>
  );
}

function FlowStatusPill({ status }: { status: AutomationFlowStatus | string }) {
  if (status === "ACTIVE") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-good-soft text-good">
        Active
      </span>
    );
  }
  if (status === "NEEDS_ATTENTION") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-warn-soft text-warn">
        Needs attention
      </span>
    );
  }
  if (status === "PENDING_APPROVAL") {
    return (
      <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-accent-soft text-accent">
        Pending approval
      </span>
    );
  }
  return (
    <span className="inline-flex px-2 py-0.5 rounded-full text-[12px] font-medium bg-sunken text-body">
      {status === "DRAFT" ? "Draft" : status}
    </span>
  );
}

function StepKindIcon({ kind }: { kind: AutomationStepKind }) {
  if (kind === "TRIGGER") {
    return (
      <div className="h-8 w-8 rounded-lg bg-accent-soft text-accent flex items-center justify-center shrink-0">
        <Zap className="h-4 w-4" />
      </div>
    );
  }
  if (kind === "VALIDATE") {
    return (
      <div className="h-8 w-8 rounded-lg bg-sunken text-body flex items-center justify-center shrink-0">
        <CheckCircle2 className="h-4 w-4" />
      </div>
    );
  }
  if (kind === "TRANSFORM") {
    return (
      <div className="h-8 w-8 rounded-lg bg-sunken text-body flex items-center justify-center shrink-0">
        <Sliders className="h-4 w-4" />
      </div>
    );
  }
  if (kind === "CONDITION") {
    return (
      <div className="h-8 w-8 rounded-lg bg-sunken text-body flex items-center justify-center shrink-0">
        <GitBranch className="h-4 w-4" />
      </div>
    );
  }
  return (
    <div className="h-8 w-8 rounded-lg bg-good-soft text-good flex items-center justify-center shrink-0">
      <Play className="h-4 w-4" />
    </div>
  );
}
