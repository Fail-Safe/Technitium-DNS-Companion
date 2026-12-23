import {
  faBolt,
  faCheck,
  faChevronDown,
  faChevronUp,
  faCircleInfo,
  faCopy,
  faExclamationTriangle,
  faPlay,
  faPlus,
  faRotate,
  faToggleOff,
  faToggleOn,
  faTrash,
  faXmark,
} from "@fortawesome/free-solid-svg-icons";
import { FontAwesomeIcon } from "@fortawesome/react-fontawesome";
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from "react";
import { AppInput, AppTextarea } from "../components/common/AppInput";
import { ConfirmModal } from "../components/common/ConfirmModal";
import { GroupCredentialStatusBanner } from "../components/common/GroupCredentialStatusBanner";
import { apiFetch, apiFetchStatus } from "../config";
import { useTechnitiumState } from "../context/useTechnitiumState";
import { useToast } from "../context/useToast";
import { useAdjustOnChange } from "../hooks/useAdjustOnChange";
import type { DomainGroup } from "../types/domainGroups";
import type {
  DnsSchedule,
  DnsScheduleAction,
  DnsScheduleDraft,
  DnsScheduleEvaluatorStatus,
  DnsScheduleStateEntry,
  DnsScheduleTokenStatus,
  DnsTemporaryOverride,
  DnsTemporaryOverrideDraft,
  DnsSchedulesStorageStatus,
  LogAlertsSmtpStatus,
  RunDnsScheduleEvaluatorResponse,
} from "../types/dnsSchedules";
import {
  isDnsOverridesPrecedenceNoteDismissed,
  rememberDnsOverridesPrecedenceNoteDismissed,
} from "../utils/dns-overrides-precedence-note";

// ── Constants ───────────────────────────────────────────────────────────────

const DAYS_OF_WEEK = [
  { label: "Sun", value: 0 },
  { label: "Mon", value: 1 },
  { label: "Tue", value: 2 },
  { label: "Wed", value: 3 },
  { label: "Thu", value: 4 },
  { label: "Fri", value: 5 },
  { label: "Sat", value: 6 },
];

const BROWSER_TIMEZONE =
  Intl.DateTimeFormat().resolvedOptions().timeZone ?? "UTC";

const DEFAULT_DRAFT: DnsScheduleDraft = {
  name: "",
  enabled: true,
  targetType: "advanced-blocking",
  advancedBlockingGroupNames: [],
  action: "block",
  domainEntries: [],
  domainGroupNames: [],
  flushCacheOnChange: false,
  notifyEmails: [],
  notifyDebounceSeconds: 300,
  notifyMessage: undefined,
  notifyMessageOnly: undefined,
  notifySubjectTemplate: undefined,
  daysOfWeek: [],
  startTime: "22:00",
  endTime: "06:00",
  timezone: BROWSER_TIMEZONE,
  nodeIds: [],
};

const DEFAULT_OVERRIDE_DRAFT: DnsTemporaryOverrideDraft = {
  name: "",
  enabled: true,
  advancedBlockingGroupNames: [],
  action: "block",
  domainEntries: [],
  domainGroupNames: [],
  flushCacheOnChange: true,
  notifyEmails: [],
  notifyDebounceSeconds: 300,
  notifyMessage: undefined,
  notifyMessageOnly: undefined,
  notifySubjectTemplate: undefined,
  nodeIds: [],
  expiresAt: null,
};

type DnsScheduleRunResult =
  RunDnsScheduleEvaluatorResponse["results"][number];

function isDeferredRunResult(result: DnsScheduleRunResult): boolean {
  return (
    result.action === "skipped" &&
    result.reason !== "already-applied" &&
    result.reason !== "already-inactive" &&
    !(result.reason?.startsWith("dry-run-would-") ?? false)
  );
}

function shouldDisplayRunResult(result: DnsScheduleRunResult): boolean {
  return result.action !== "skipped" || isDeferredRunResult(result);
}

function formatRunResultDetail(result: DnsScheduleRunResult): string {
  const detail = result.error ?? result.reason ?? "";
  if (detail === "no-validated-primary") return "No validated Primary is available.";
  if (detail === "node-not-configured") return "The selected node is no longer configured.";
  if (detail === "no-configured-nodes") return "No DNS nodes are configured.";
  if (detail === "deferred-advanced-blocking-cleanup") return "Waiting for Advanced Blocking cleanup before switching to built-in mode.";
  return detail.replace(
    /^deferred-node-unreachable:\s*/,
    "Deferred until node is reachable: ",
  );
}

function getIncompleteRunDetail(result: RunDnsScheduleEvaluatorResponse): string | undefined {
  const deferred = result.results.filter(isDeferredRunResult);
  const pending = result.pendingRecoveryCount ?? 0;
  if (result.errored === 0 && pending === 0 && deferred.length === 0) return;
  const issues: string[] = [];
  if (result.errored) issues.push(`${result.errored} error${result.errored === 1 ? "" : "s"}`);
  if (pending) issues.push(`${pending} awaiting recovery`);
  if (deferred.length) issues.push(`${deferred.length} deferred target${deferred.length === 1 ? "" : "s"}`);
  // The result table contains every target and reason; keep the toast short.
  const detail = deferred.length ? ` ${formatRunResultDetail(deferred[0])}` : "";
  return `${issues.join(", ")}.${detail}`;
}

// ── Helpers ─────────────────────────────────────────────────────────────────

const readApiErrorMessage = async (
  response: Response,
  fallback: string,
): Promise<string> => {
  try {
    const payload = (await response.json()) as
      | { message?: string; error?: string; errors?: string[] }
      | string;
    if (typeof payload === "string" && payload.trim()) return payload;
    if (payload && typeof payload === "object") {
      if (typeof payload.message === "string" && payload.message.trim()) {
        if (Array.isArray(payload.errors) && payload.errors.length > 0) {
          return `${payload.message}: ${payload.errors.join(", ")}`;
        }
        return payload.message;
      }
      if (typeof payload.error === "string" && payload.error.trim()) {
        return payload.error;
      }
    }
  } catch {
    // ignore
  }
  return fallback;
};

function formatLocalDateTime(iso: string | undefined | null): string {
  if (!iso) return "Never";
  try {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return iso;
    return date.toLocaleString(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  } catch {
    return iso;
  }
}

function toDateTimeLocalValue(iso: string | undefined | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const offsetMs = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offsetMs).toISOString().slice(0, 16);
}

function fromDateTimeLocalValue(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function getPresetExpiration(preset: string): string | null {
  const now = new Date();
  if (preset === "one-hour") {
    return new Date(now.getTime() + 60 * 60 * 1000).toISOString();
  }
  if (preset === "two-hours") {
    return new Date(now.getTime() + 2 * 60 * 60 * 1000).toISOString();
  }
  if (preset === "until-tomorrow") {
    const tomorrowMorning = new Date(now);
    tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
    tomorrowMorning.setHours(8, 0, 0, 0);
    return tomorrowMorning.toISOString();
  }
  if (preset === "until-turned-off") {
    return null;
  }
  return null;
}

function isExpired(expiresAt: string | undefined | null): boolean {
  if (!expiresAt) return false;
  const expires = new Date(expiresAt).getTime();
  return !Number.isNaN(expires) && expires <= Date.now();
}

function formatDaysOfWeek(days: number[]): string {
  if (days.length === 0) return "Every day";
  if (days.length === 7) return "Every day";
  const sorted = [...days].sort((a, b) => a - b);
  const labels = sorted.map(
    (d) => DAYS_OF_WEEK.find((dow) => dow.value === d)?.label ?? String(d),
  );
  return labels.join(", ");
}

function formatTimeWindow(startTime: string, endTime: string): string {
  const isOvernight = startTime > endTime;
  return `${startTime} – ${endTime}${isOvernight ? " (+1 day)" : ""}`;
}

function formatNodeScope(nodeIds: string[]): string {
  return nodeIds.length > 0 ? nodeIds.join(", ") : "All nodes";
}

function areStringSetsEqual(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false;
  const bSet = new Set(b);
  return a.every((value) => bSet.has(value));
}

function shouldShowAppliedVia(
  scheduleNodeIds: string[],
  appliedNodeIds: string[],
): boolean {
  if (appliedNodeIds.length === 0) return false;
  if (scheduleNodeIds.length === 0) return true;
  return !areStringSetsEqual(scheduleNodeIds, appliedNodeIds);
}

// ── Sub-components ───────────────────────────────────────────────────────────

function TokenStatusCard({
  tokenStatus,
  storageStatus,
  onRevalidate,
  revalidating,
}: {
  tokenStatus: DnsScheduleTokenStatus | null;
  storageStatus: DnsSchedulesStorageStatus | null;
  onRevalidate?: () => void;
  revalidating?: boolean;
}) {
  // Don't render until token status has loaded and validation has completed.
  // valid === null means the backend fetch returned but validation is still
  // in-flight; showing the banner at that point is a false positive.
  if (tokenStatus === null || (tokenStatus.configured && tokenStatus.valid === null)) {
    return null;
  }

  const tokenOk = tokenStatus.valid === true && tokenStatus.hasAppsModify === true;
  // Treat null storageStatus as still-loading (not broken).
  const storageOk = storageStatus === null || storageStatus.ready === true;

  if (tokenOk && storageOk) return null;

  return (
    <div className="log-alerts__status-cards">
      {!storageOk && storageStatus && (
        <div className="log-alerts__status-card log-alerts__status-card--warn">
          <div className="log-alerts__status-card-icon">
            <FontAwesomeIcon icon={faExclamationTriangle} />
          </div>
          <div className="log-alerts__status-card-body">
            <strong>Storage unavailable</strong>
            <p>
              {storageStatus.enabled
                ? "The companion SQLite database is not ready. Check container logs."
                : "DNS Schedules storage is disabled (DNS_SCHEDULES_ENABLED=false)."}
            </p>
          </div>
        </div>
      )}
      {!tokenOk && (
        <div className="log-alerts__status-card log-alerts__status-card--warn">
          <div className="log-alerts__status-card-icon">
            <FontAwesomeIcon icon={faExclamationTriangle} />
          </div>
          <div className="log-alerts__status-card-body">
            <strong>
              {tokenStatus?.configured
                ? tokenStatus.hasAppsModify === false
                  ? "Schedule token lacks Apps: Modify permission"
                  : "Schedule token is invalid"
                : "TECHNITIUM_SCHEDULE_TOKEN not configured"}
            </strong>
            <p>
              {tokenStatus?.reason ??
                "The schedule evaluator requires a dedicated Technitium API token with Apps: Modify permission to update Advanced Blocking config on a schedule."}
            </p>
            <p className="log-alerts__status-card-hint">
              <strong>Step 1 — Create a dedicated user:</strong>{" "}
              In Technitium DNS, go to <strong>Administration → Users</strong>{" "}
              tab. Click <strong>Add User</strong>, enter a username (e.g.,{" "}
              <code>companion-scheduler</code>) and a strong password, then
              click <strong>Add</strong>.
            </p>
            <p className="log-alerts__status-card-hint">
              <strong>Step 2 — Grant Apps: Modify permission:</strong>{" "}
              Open the <strong>Permissions</strong> tab. Find the{" "}
              <strong>Apps</strong> section and click its <strong>⋮</strong>{" "}
              menu → <strong>Edit Permissions</strong>. In the User Permissions
              box, select <code>companion-scheduler</code> from the{" "}
              <strong>Add User</strong> dropdown — View and Modify will be
              pre-checked. Leave Delete unchecked and click <strong>Save</strong>.
            </p>
            <p className="log-alerts__status-card-hint">
              <strong>Step 3 — Create an API token:</strong>{" "}
              Open the <strong>Sessions</strong> tab, click{" "}
              <strong>Create Token</strong>, select{" "}
              <code>companion-scheduler</code>, and name the token{" "}
              <code>TECHNITIUM_SCHEDULE_TOKEN</code>. After clicking{" "}
              <strong>Create</strong>, copy the token immediately — it will
              not be shown again.
            </p>
            <p className="log-alerts__status-card-hint">
              <strong>Step 4 — Add it to your environment:</strong>{" "}
              Add <code>TECHNITIUM_SCHEDULE_TOKEN=&lt;your-token&gt;</code> to
              your <code>.env</code> file, then restart the container.
            </p>
            {onRevalidate && tokenStatus?.configured && (
              <p className="log-alerts__status-card-hint">
                <strong>Already configured?</strong> If you recently updated
                permissions or replaced the token, click{" "}
                <button
                  className="btn btn--secondary btn--sm"
                  onClick={onRevalidate}
                  disabled={revalidating}
                >
                  {revalidating ? "Re-validating…" : "Re-validate token"}
                </button>{" "}
                to refresh the validation result without restarting the server.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

// ── Clock arc preview ────────────────────────────────────────────────────────

const CLOCK_SNAP_MIN = 5; // drag snaps to 5-minute intervals

function TimeWindowArc({
  startTime,
  endTime,
  onStartChange,
  onEndChange,
}: {
  startTime: string;
  endTime: string;
  onStartChange?: (t: string) => void;
  onEndChange?: (t: string) => void;
}) {
  const S = 160, CX = 80, CY = 80;
  const OR = 66, IR = 50;
  const LR = 34;

  const interactive = !!(onStartChange || onEndChange);

  const svgRef = useRef<SVGSVGElement>(null);
  const [draggingDot, setDraggingDot] = useState<"start" | "end" | null>(null);
  const [hovered, setHovered] = useState<"start" | "end" | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  // Always-fresh move handler via useEffectEvent: reads current draggingDot /
  // callbacks without re-subscribing the document listeners on every render.
  const handleMove = useEffectEvent((clientX: number, clientY: number) => {
    const which = draggingDot;
    if (!which) return;
    const svg = svgRef.current;
    if (!svg) return;
    const rect = svg.getBoundingClientRect();
    const svgX = ((clientX - rect.left) / rect.width) * S;
    const svgY = ((clientY - rect.top) / rect.height) * S;
    const dx = svgX - CX, dy = svgY - CY;
    const rawAngle = Math.atan2(dy, dx);
    const minuteAngle = rawAngle + Math.PI / 2;
    const normalized =
      ((minuteAngle % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    const rawMin = (normalized / (2 * Math.PI)) * 1440;
    const snapped = Math.round(rawMin / CLOCK_SNAP_MIN) * CLOCK_SNAP_MIN % 1440;
    const h = Math.floor(snapped / 60) % 24;
    const m = snapped % 60;
    const time = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    if (which === "start") onStartChange?.(time);
    else onEndChange?.(time);
  });

  useEffect(() => {
    const onMouseMove = (e: MouseEvent) => handleMove(e.clientX, e.clientY);
    const onTouchMove = (e: TouchEvent) => {
      const t = e.touches[0];
      if (t) {
        e.preventDefault();
        handleMove(t.clientX, t.clientY);
      }
    };
    const onEnd = () => {
      if (draggingDot) {
        setDraggingDot(null);
        setIsDragging(false);
        setHovered(null);
      }
    };
    document.addEventListener("mousemove", onMouseMove);
    document.addEventListener("mouseup", onEnd);
    document.addEventListener("touchmove", onTouchMove, { passive: false });
    document.addEventListener("touchend", onEnd);
    return () => {
      document.removeEventListener("mousemove", onMouseMove);
      document.removeEventListener("mouseup", onEnd);
      document.removeEventListener("touchmove", onTouchMove);
      document.removeEventListener("touchend", onEnd);
    };
  }, [draggingDot]); // re-subscribe only when the dragged dot changes

  const startDot = (e: React.MouseEvent | React.TouchEvent, which: "start" | "end") => {
    e.preventDefault();
    if (!interactive) return;
    setDraggingDot(which);
    setIsDragging(true);
  };

  const toMin = (t: string): number => {
    const [h = 0, m = 0] = t.split(":").map(Number);
    return h * 60 + m;
  };
  const toAngle = (min: number) => -Math.PI / 2 + (min / 1440) * 2 * Math.PI;
  const polar = (r: number, a: number): [number, number] => [
    CX + r * Math.cos(a),
    CY + r * Math.sin(a),
  ];
  const r1 = (n: number) => Math.round(n * 10) / 10;

  const startMin = toMin(startTime);
  const endMin = toMin(endTime);
  const isOvernight = startMin > endMin;
  const activeMin = isOvernight ? 1440 - startMin + endMin : endMin - startMin;
  const dh = Math.floor(activeMin / 60);
  const dm = activeMin % 60;
  const durationLabel = dm === 0 ? `${dh}h` : `${dh}h ${dm}m`;
  const largeArc = activeMin > 720 ? 1 : 0;

  const sa = toAngle(startMin), ea = toAngle(endMin);
  const [sox, soy] = polar(OR, sa);
  const [eox, eoy] = polar(OR, ea);
  const [six, siy] = polar(IR, sa);
  const [eix, eiy] = polar(IR, ea);

  const arcPath = [
    `M${r1(sox)} ${r1(soy)}`,
    `A${OR} ${OR} 0 ${largeArc} 1 ${r1(eox)} ${r1(eoy)}`,
    `L${r1(eix)} ${r1(eiy)}`,
    `A${IR} ${IR} 0 ${largeArc} 0 ${r1(six)} ${r1(siy)}`,
    "Z",
  ].join(" ");

  const cardinals = [
    { h: 0, label: "0" },
    { h: 6, label: "6" },
    { h: 12, label: "12" },
    { h: 18, label: "18" },
  ] as const;

  const dotR = (which: "start" | "end") =>
    hovered === which || (isDragging && draggingDot === which) ? 6 : 4;

  const dotCursor = (which: "start" | "end"): React.CSSProperties =>
    interactive
      ? { cursor: isDragging && draggingDot === which ? "grabbing" : "grab" }
      : {};

  return (
    <div
      className="dns-schedules__clock-arc"
      style={interactive ? { userSelect: "none" } : undefined}
    >
      <svg
        ref={svgRef}
        width={S}
        height={S}
        viewBox={`0 0 ${S} ${S}`}
        style={isDragging ? { cursor: "grabbing" } : undefined}
        aria-label={`Time window: ${startTime}–${endTime}, ${durationLabel}`}
        role="img"
      >
        {/* Track ring */}
        <circle
          cx={CX} cy={CY} r={(OR + IR) / 2}
          fill="none"
          stroke="var(--color-bg-tertiary)"
          strokeWidth={OR - IR}
        />

        {/* Active window arc */}
        <path
          d={arcPath}
          fill="var(--color-primary)" fillOpacity="0.2"
          stroke="var(--color-primary)" strokeWidth="1.5" strokeOpacity="0.7"
        />

        {/* Hour ticks (painted over arc as dividers) */}
        {Array.from({ length: 24 }, (_, h) => {
          const a = toAngle(h * 60);
          const isMajor = h % 6 === 0;
          const [ix, iy] = polar(isMajor ? IR : IR + 5, a);
          const [ox, oy] = polar(OR, a);
          return (
            <line key={h} x1={ix} y1={iy} x2={ox} y2={oy}
              stroke="var(--color-bg-secondary)"
              strokeWidth={isMajor ? 1.5 : 0.75}
            />
          );
        })}

        {/* Cardinal labels */}
        {cardinals.map(({ h, label }) => {
          const [lx, ly] = polar(LR, toAngle(h * 60));
          return (
            <text key={h} x={lx} y={ly}
              textAnchor="middle" dominantBaseline="middle"
              fontSize="9" fill="var(--color-text-tertiary)"
            >
              {label}
            </text>
          );
        })}

        {/* Duration in center */}
        <text x={CX} y={isOvernight ? CY - 7 : CY}
          textAnchor="middle" dominantBaseline="middle"
          fontSize="13" fontWeight="600" fill="var(--color-text-primary)"
        >
          {durationLabel}
        </text>
        {isOvernight && (
          <text x={CX} y={CY + 8}
            textAnchor="middle" dominantBaseline="middle"
            fontSize="8" fill="var(--color-text-tertiary)"
          >
            overnight
          </text>
        )}

        {/* Start dot — draggable */}
        <circle
          cx={sox} cy={soy} r={dotR("start")}
          fill="var(--color-primary)"
          style={dotCursor("start")}
          onMouseDown={(e) => startDot(e, "start")}
          onTouchStart={(e) => startDot(e, "start")}
          onMouseEnter={() => { if (!isDragging) setHovered("start"); }}
          onMouseLeave={() => { if (!isDragging) setHovered(null); }}
        />

        {/* End dot — draggable */}
        <circle
          cx={eox} cy={eoy} r={dotR("end")}
          fill="var(--color-primary)" fillOpacity="0.5"
          style={dotCursor("end")}
          onMouseDown={(e) => startDot(e, "end")}
          onTouchStart={(e) => startDot(e, "end")}
          onMouseEnter={() => { if (!isDragging) setHovered("end"); }}
          onMouseLeave={() => { if (!isDragging) setHovered(null); }}
        />
      </svg>
    </div>
  );
}

// ── Notification template preview ──────────────────────────────────────────

/**
 * Custom MIME type for template token drags. Distinct from `text/plain` so
 * arbitrary text drops still behave normally — only chips dragged from the
 * token palette match this type, which scopes our drop-handler logic.
 */
const TOKEN_MIME = "application/x-template-token";

const TEMPLATE_TOKEN_DOCS: Array<{ token: string; description: string }> = [
  { token: "{scheduleName}", description: "The schedule's display name" },
  { token: "{scheduleId}", description: "Internal schedule UUID" },
  { token: "{overrideName}", description: "The temporary override's display name" },
  { token: "{overrideId}", description: "Internal temporary override UUID" },
  { token: "{expiresAt}", description: "Temporary override expiry, or 'When turned off'" },
  { token: "{startTime}", description: 'Window start, 24-hour (e.g. "22:00")' },
  {
    token: "{startTime12}",
    description: 'Window start, 12-hour (e.g. "10:00 PM")',
  },
  { token: "{endTime}", description: 'Window end, 24-hour (e.g. "06:00")' },
  {
    token: "{endTime12}",
    description: 'Window end, 12-hour (e.g. "6:00 AM")',
  },
  { token: "{timezone}", description: "IANA timezone" },
  {
    token: "{daysOfWeek}",
    description: 'Days when active (e.g. "Mon, Wed, Fri" or "every day")',
  },
  { token: "{action}", description: '"block" or "allow"' },
  { token: "{groups}", description: "Comma-separated AB group names" },
  {
    token: "{matchedCount}",
    description: "Number of matching log entries since last alert",
  },
  { token: "{latestMatchAt}", description: "ISO timestamp of most recent match" },
  { token: "{domain}", description: "Domain from the first matching query" },
  {
    token: "{rootDomain}",
    description:
      'Registrable domain only (e.g. "googlevideo.com" for "rr1---x.googlevideo.com") — uses the Public Suffix List, so "bbc.co.uk" stays "bbc.co.uk"',
  },
  { token: "{client}", description: "Client (name or IP) from first match" },
  { token: "{nodeId}", description: "DNS node where the match occurred" },
];

const DAY_NAMES_FRONTEND = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function to12HourFrontend(hhmm: string): string {
  const m = (hhmm ?? "").trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return hhmm;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (!Number.isInteger(h) || h < 0 || h > 23 || min < 0 || min > 59)
    return hhmm;
  const period = h >= 12 ? "PM" : "AM";
  const hr12 = h % 12 === 0 ? 12 : h % 12;
  return `${hr12}:${String(min).padStart(2, "0")} ${period}`;
}

type NotificationPreviewDraft = Pick<
  DnsScheduleDraft,
  | "name"
  | "advancedBlockingGroupNames"
  | "action"
  | "domainEntries"
  | "nodeIds"
  | "notifyMessage"
  | "notifySubjectTemplate"
> &
  Partial<
    Pick<DnsScheduleDraft, "daysOfWeek" | "startTime" | "endTime" | "timezone">
  > & {
    expiresAt?: string | null;
  };

function previewContextFromDraft(
  draft: NotificationPreviewDraft,
): Record<string, string> {
  const days =
    !draft.daysOfWeek || draft.daysOfWeek.length === 0 || draft.daysOfWeek.length === 7
      ? "every day"
      : [...draft.daysOfWeek]
          .sort((a, b) => a - b)
          .map((d) => DAY_NAMES_FRONTEND[d])
          .join(", ");
  return {
    scheduleName: draft.name || "(unnamed schedule)",
    scheduleId: "00000000-preview",
    overrideName: draft.name || "(unnamed override)",
    overrideId: "00000000-preview",
    expiresAt: draft.expiresAt ?? "When turned off",
    startTime: draft.startTime ?? "22:00",
    startTime12: to12HourFrontend(draft.startTime ?? "22:00"),
    endTime: draft.endTime ?? "06:00",
    endTime12: to12HourFrontend(draft.endTime ?? "06:00"),
    timezone: draft.timezone ?? BROWSER_TIMEZONE,
    daysOfWeek: days,
    action: draft.action,
    groups: draft.advancedBlockingGroupNames.join(", ") || "(no groups)",
    matchedCount: "3",
    latestMatchAt: new Date().toISOString(),
    domain: draft.domainEntries[0] ?? "example.com",
    // The live preview uses sample values, which are typically already
    // root-form (e.g. "example.com"). At send time the backend computes the
    // real {rootDomain} via the Public Suffix List on the matched query.
    rootDomain: draft.domainEntries[0] ?? "example.com",
    client: "192.168.1.42",
    nodeId: draft.nodeIds[0] ?? "node-1",
  };
}

function renderTemplatePreview(
  template: string,
  context: Record<string, string>,
): string {
  return template.replace(/\{([A-Za-z0-9_]+)\}/g, (match, key: string) => {
    return Object.prototype.hasOwnProperty.call(context, key)
      ? context[key]
      : match;
  });
}

function TokenChip({
  token,
  description,
  onChipClick,
}: {
  token: string;
  description: string;
  onChipClick: (token: string) => void;
}) {
  const [dragging, setDragging] = useState(false);
  const handleDragStart = (e: DragEvent<HTMLSpanElement>) => {
    e.dataTransfer.setData(TOKEN_MIME, token);
    // text/plain fallback lets the chip be dragged into non-template inputs
    // (e.g. an external editor) as a sensible default.
    e.dataTransfer.setData("text/plain", token);
    e.dataTransfer.effectAllowed = "copy";
    setDragging(true);
  };
  return (
    <span
      draggable
      onDragStart={handleDragStart}
      onDragEnd={() => setDragging(false)}
      onClick={() => onChipClick(token)}
      title={`${description} — drag into a field, or click to insert at cursor`}
      style={{
        display: "inline-flex",
        alignItems: "center",
        padding: "0.15rem 0.5rem",
        margin: "0.15rem",
        borderRadius: "999px",
        background: dragging
          ? "var(--color-accent, #4a90e2)"
          : "var(--color-bg-subtle, #eef2f7)",
        color: dragging ? "#fff" : "var(--color-fg, inherit)",
        border: "1px solid var(--color-border, #d0d7de)",
        fontFamily: "monospace",
        fontSize: "0.8rem",
        cursor: dragging ? "grabbing" : "grab",
        userSelect: "none",
        transition: "background 0.1s, transform 0.1s",
        transform: dragging ? "scale(0.97)" : "none",
      }}
    >
      {token}
    </span>
  );
}

function NotificationTemplatePreview({
  draft,
  onChipClick,
}: {
  draft: NotificationPreviewDraft;
  onChipClick: (token: string) => void;
}) {
  const context = previewContextFromDraft(draft);
  const renderedSubject = draft.notifySubjectTemplate
    ? renderTemplatePreview(draft.notifySubjectTemplate, context)
    : null;
  const renderedBody = draft.notifyMessage
    ? renderTemplatePreview(draft.notifyMessage, context)
    : null;

  return (
    <div style={{ marginTop: "0.5rem", fontSize: "0.85rem" }}>
      <div style={{ marginBottom: "0.75rem" }}>
        <div style={{ marginBottom: "0.35rem" }}>
          <strong>Tokens</strong>
          <span
            style={{
              marginLeft: "0.5rem",
              color: "var(--color-fg-muted, #888)",
              fontSize: "0.8rem",
            }}
          >
            drag a chip into the subject/message above, or click to insert at
            the cursor of the last-focused field
          </span>
        </div>
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "0.1rem",
          }}
        >
          {TEMPLATE_TOKEN_DOCS.map((doc) => (
            <TokenChip
              key={doc.token}
              token={doc.token}
              description={doc.description}
              onChipClick={onChipClick}
            />
          ))}
        </div>
        <p
          style={{
            margin: "0.5rem 0 0",
            color: "var(--color-fg-muted, #888)",
            fontSize: "0.8rem",
          }}
        >
          Hover a chip to see what it expands to. Unknown tokens like{" "}
          <code>{"{statTime}"}</code> are left literal in the delivered email
          so typos are visible.
        </p>
      </div>
      {(renderedSubject || renderedBody) && (
        <div
          style={{
            border: "1px solid var(--color-border, #ccc)",
            borderRadius: "4px",
            padding: "0.5rem 0.75rem",
            background: "var(--color-bg-subtle, #f5f5f5)",
          }}
        >
          <div
            style={{
              fontSize: "0.75rem",
              color: "var(--color-fg-muted, #888)",
              marginBottom: "0.25rem",
            }}
          >
            Live preview (sample values)
          </div>
          {renderedSubject && (
            <div style={{ marginBottom: renderedBody ? "0.5rem" : 0 }}>
              <strong>Subject:</strong>{" "}
              <span style={{ fontFamily: "monospace" }}>{renderedSubject}</span>
            </div>
          )}
          {renderedBody && (
            <div>
              <strong>Body:</strong>
              <pre
                style={{
                  margin: "0.25rem 0 0",
                  whiteSpace: "pre-wrap",
                  fontFamily: "monospace",
                  fontSize: "0.85rem",
                }}
              >
                {renderedBody}
              </pre>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

interface ScheduleFormProps {
  draft: DnsScheduleDraft;
  onChange: (draft: DnsScheduleDraft) => void;
  onSave: () => void;
  onCancel: () => void;
  submitting: boolean;
  isNew: boolean;
  availableNodeIds: string[];
  availableAbGroups: string[];
  availableDomainGroups: DomainGroup[];
  smtpStatus?: LogAlertsSmtpStatus | null;
  knownEmails?: string[];
  tokenStatus?: DnsScheduleTokenStatus | null;
}

function ScheduleForm({
  draft,
  onChange,
  onSave,
  onCancel,
  submitting,
  isNew,
  availableNodeIds,
  availableAbGroups,
  availableDomainGroups,
  smtpStatus,
  knownEmails,
  tokenStatus,
}: ScheduleFormProps) {
  // Both textareas keep their raw text in local state so blank lines (the
  // empty trailing line that gets created the moment the user presses Enter)
  // survive while typing. If we derived these from the committed draft
  // arrays, the array→string round-trip would drop the trailing empty line
  // every keystroke and the cursor would snap back to the previous row,
  // preventing multi-line input. Parsing + commit happens on blur.
  const [domainEntriesText, setDomainEntriesText] = useState(() =>
    draft.domainEntries.join("\n"),
  );
  const [emailText, setEmailText] = useState(() => draft.notifyEmails.join("\n"));

  // Drag-and-drop / click-to-insert state for template token chips.
  // We track which template field was most recently focused so a chip click
  // (no drop position) inserts at that field's cursor instead of guessing.
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const messageTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [lastFocusedTemplateField, setLastFocusedTemplateField] = useState<
    "subject" | "body" | null
  >(null);

  const insertTokenIntoField = useCallback(
    (field: "subject" | "body", token: string, dropTarget?: HTMLElement) => {
      if (field === "subject") {
        const el =
          (dropTarget as HTMLInputElement | undefined) ??
          subjectInputRef.current;
        const current = draft.notifySubjectTemplate ?? "";
        const start = el?.selectionStart ?? current.length;
        const end = el?.selectionEnd ?? start;
        const next = current.slice(0, start) + token + current.slice(end);
        onChange({ ...draft, notifySubjectTemplate: next || undefined });
        queueMicrotask(() => {
          const node = subjectInputRef.current;
          if (!node) return;
          node.focus();
          const pos = start + token.length;
          node.setSelectionRange(pos, pos);
        });
      } else {
        const el =
          (dropTarget as HTMLTextAreaElement | undefined) ??
          messageTextareaRef.current;
        const current = draft.notifyMessage ?? "";
        const start = el?.selectionStart ?? current.length;
        const end = el?.selectionEnd ?? start;
        const next = current.slice(0, start) + token + current.slice(end);
        onChange({
          ...draft,
          notifyMessage: next || undefined,
          notifyMessageOnly: next ? draft.notifyMessageOnly : false,
        });
        queueMicrotask(() => {
          const node = messageTextareaRef.current;
          if (!node) return;
          node.focus();
          const pos = start + token.length;
          node.setSelectionRange(pos, pos);
        });
      }
    },
    [draft, onChange],
  );

  const handleChipClick = useCallback(
    (token: string) => {
      const target = lastFocusedTemplateField ?? "body";
      insertTokenIntoField(target, token);
    },
    [insertTokenIntoField, lastFocusedTemplateField],
  );

  const handleTemplateFieldDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes(TOKEN_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  };

  const handleSubjectDrop = (e: DragEvent<HTMLInputElement>) => {
    const token = e.dataTransfer.getData(TOKEN_MIME);
    if (!token) return;
    e.preventDefault();
    insertTokenIntoField("subject", token, e.currentTarget);
  };

  const handleMessageDrop = (e: DragEvent<HTMLTextAreaElement>) => {
    const token = e.dataTransfer.getData(TOKEN_MIME);
    if (!token) return;
    e.preventDefault();
    insertTokenIntoField("body", token, e.currentTarget);
  };

  const commitDomainEntriesText = (text: string) => {
    const entries = text
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    setDomainEntriesText(entries.join("\n"));
    onChange({ ...draft, domainEntries: entries });
  };

  const handleDayToggle = (day: number) => {
    const next = draft.daysOfWeek.includes(day)
      ? draft.daysOfWeek.filter((d) => d !== day)
      : [...draft.daysOfWeek, day];
    onChange({ ...draft, daysOfWeek: next });
  };

  const handleNodeToggle = (nodeId: string) => {
    const next = draft.nodeIds.includes(nodeId)
      ? draft.nodeIds.filter((id) => id !== nodeId)
      : [...draft.nodeIds, nodeId];
    onChange({ ...draft, nodeIds: next });
  };

  return (
    <div className="log-alerts__rule-form">
      <div className="log-alerts__form-grid">
        {/* Name */}
        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Schedule name</label>
          <AppInput
            value={draft.name}
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
            placeholder="e.g. Kids bedtime block"
            disabled={submitting}
          />
        </div>

        {/* Enabled */}
        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Enabled</label>
          <button
            type="button"
            className={`log-alerts__toggle-btn ${draft.enabled ? "log-alerts__toggle-btn--on" : "log-alerts__toggle-btn--off"}`}
            onClick={() => onChange({ ...draft, enabled: !draft.enabled })}
            disabled={submitting}
          >
            <FontAwesomeIcon
              icon={draft.enabled ? faToggleOn : faToggleOff}
            />
            <span>{draft.enabled ? "Enabled" : "Disabled"}</span>
          </button>
        </div>

        {/* Blocking target */}
        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">Blocking target</label>
          <div className="log-alerts__radio-group">
            <label className="log-alerts__radio-label">
              <input
                type="radio"
                name="schedule-target-type"
                value="advanced-blocking"
                checked={draft.targetType !== "built-in"}
                disabled={submitting}
                onChange={() =>
                  onChange({ ...draft, targetType: "advanced-blocking" })
                }
              />
              Advanced Blocking group
            </label>
            <label className="log-alerts__radio-label">
              <input
                type="radio"
                name="schedule-target-type"
                value="built-in"
                checked={draft.targetType === "built-in"}
                disabled={submitting}
                onChange={() =>
                  onChange({
                    ...draft,
                    targetType: "built-in",
                    advancedBlockingGroupNames: [],
                    notifyEmails: [],
                  })
                }
              />
              Built-in blocking (all clients)
            </label>
          </div>
        </div>

        {/* AB Group — only for advanced-blocking mode */}
        {draft.targetType !== "built-in" && (
        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">
            Advanced Blocking group
            {availableAbGroups.length === 0 && (
              <span className="log-alerts__form-hint">
                {" "}(case-sensitive, must match exactly)
              </span>
            )}
          </label>
          {availableAbGroups.length > 0 ? (
            <div className="logs-page__ab-group-pills">
              {availableAbGroups.map((name) => {
                const selected = draft.advancedBlockingGroupNames.includes(name);
                return (
                  <label
                    key={name}
                    className={`logs-page__ab-group-pill${selected ? " logs-page__ab-group-pill--selected" : ""}`}
                  >
                    <input
                      className="logs-page__ab-group-pill__checkbox"
                      type="checkbox"
                      checked={selected}
                      disabled={submitting}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...draft.advancedBlockingGroupNames, name]
                          : draft.advancedBlockingGroupNames.filter((g) => g !== name);
                        onChange({ ...draft, advancedBlockingGroupNames: next });
                      }}
                    />
                    <span className="logs-page__ab-group-pill__label">
                      {name}
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <AppInput
              value={draft.advancedBlockingGroupNames.join(", ")}
              onChange={(e) =>
                onChange({
                  ...draft,
                  advancedBlockingGroupNames: e.target.value
                    .split(",")
                    .map((v) => v.trim())
                    .filter((v) => v.length > 0),
                })
              }
              placeholder="e.g. Kids, Parents"
              disabled={submitting}
            />
          )}
        </div>
        )}

        {/* Action */}
        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Action during window</label>
          <div className="log-alerts__radio-group">
            {(["block", "allow"] as DnsScheduleAction[]).map((action) => (
              <label key={action} className="log-alerts__radio-label">
                <input
                  type="radio"
                  name="schedule-action"
                  value={action}
                  checked={draft.action === action}
                  onChange={() => onChange({ ...draft, action })}
                  disabled={submitting}
                />
                <span>
                  {action === "block" ? "Block (add to blocked list)" : "Allow (add to allowed list)"}
                </span>
              </label>
            ))}
          </div>
        </div>

        {/* Domain Groups */}
        {availableDomainGroups.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Domain Groups{" "}
              <span className="log-alerts__form-hint">
                (entries resolved fresh at each evaluation run)
              </span>
            </label>
            <div className="logs-page__ab-group-pills">
              {availableDomainGroups.map((dg) => {
                const selected = draft.domainGroupNames.includes(dg.name);
                return (
                  <label
                    key={dg.id}
                    className={`logs-page__ab-group-pill${selected ? " logs-page__ab-group-pill--selected" : ""}`}
                  >
                    <input
                      className="logs-page__ab-group-pill__checkbox"
                      type="checkbox"
                      checked={selected}
                      disabled={submitting}
                      onChange={() => {
                        const next = selected
                          ? draft.domainGroupNames.filter((n) => n !== dg.name)
                          : [...draft.domainGroupNames, dg.name];
                        onChange({ ...draft, domainGroupNames: next });
                      }}
                    />
                    <span className="logs-page__ab-group-pill__label">
                      {dg.name}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        {/* Domain entries */}
        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">
            Domain entries{" "}
            <span className="log-alerts__form-hint">(one per line)</span>
          </label>
          <AppTextarea
            value={domainEntriesText}
            onChange={(e) => setDomainEntriesText(e.target.value)}
            onBlur={() => commitDomainEntriesText(domainEntriesText)}
            placeholder={"social.example.com\ngaming.example.com"}
            rows={4}
            disabled={submitting}
            className="log-alerts__domain-textarea"
          />
        </div>

        {/* Days of week */}
        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">
            Days of week{" "}
            <span className="log-alerts__form-hint">(empty = every day)</span>
          </label>
          <div className="dns-schedules__dow-grid">
            {DAYS_OF_WEEK.map((dow) => (
              <label key={dow.value} className="dns-schedules__dow-label">
                <input
                  type="checkbox"
                  checked={draft.daysOfWeek.includes(dow.value)}
                  onChange={() => handleDayToggle(dow.value)}
                  disabled={submitting}
                />
                <span>{dow.label}</span>
              </label>
            ))}
          </div>
        </div>

        {/* Time window */}
        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Start time (24h)</label>
          <AppInput
            type="time"
            value={draft.startTime}
            onChange={(e) => onChange({ ...draft, startTime: e.target.value })}
            disabled={submitting}
          />
        </div>

        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">
            End time (24h){" "}
            <span className="log-alerts__form-hint">
              {draft.startTime > draft.endTime ? "(overnight — spans midnight)" : ""}
            </span>
          </label>
          <AppInput
            type="time"
            value={draft.endTime}
            onChange={(e) => onChange({ ...draft, endTime: e.target.value })}
            disabled={submitting}
          />
        </div>

        {/* Time window arc preview — dots are draggable */}
        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <TimeWindowArc
            startTime={draft.startTime}
            endTime={draft.endTime}
            onStartChange={
              submitting
                ? undefined
                : (t) => onChange({ ...draft, startTime: t })
            }
            onEndChange={
              submitting
                ? undefined
                : (t) => onChange({ ...draft, endTime: t })
            }
          />
        </div>

        {/* Timezone */}
        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Timezone</label>
          {BROWSER_TIMEZONE === "UTC" ? (
            <span className="log-alerts__form-hint">UTC</span>
          ) : (
            <div className="log-alerts__radio-group">
              {(["UTC", BROWSER_TIMEZONE] as const).map((tz) => (
                <label key={tz} className="log-alerts__radio-label">
                  <input
                    type="radio"
                    name="schedule-timezone"
                    value={tz}
                    checked={draft.timezone === tz}
                    onChange={() => onChange({ ...draft, timezone: tz })}
                    disabled={submitting}
                  />
                  <span>{tz}</span>
                </label>
              ))}
            </div>
          )}
        </div>

        {/* Cache flush */}
        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">DNS cache flush</label>
          <label className="log-alerts__radio-label">
            <input
              type="checkbox"
              checked={draft.flushCacheOnChange}
              onChange={(e) =>
                onChange({ ...draft, flushCacheOnChange: e.target.checked })
              }
              disabled={submitting}
            />
            <span>Flush DNS cache when schedule activates or deactivates</span>
          </label>
          {draft.flushCacheOnChange && tokenStatus?.hasCacheDelete !== true && (
            <p className="log-alerts__form-hint">
              Requires <strong>Cache: Delete</strong> permission on the
              companion-scheduler user (Administration → Permissions → Cache →
              Edit Permissions). Flush is best-effort — schedule evaluation
              succeeds even if the flush fails.
            </p>
          )}
          {draft.flushCacheOnChange && tokenStatus?.hasCacheDelete === false && (
            <p className="log-alerts__form-hint log-alerts__form-hint--warn">
              The companion-scheduler token does not have Cache: Delete
              permission. Cache flush will be skipped.
            </p>
          )}
        </div>

        {/* Email notifications — not available in built-in mode */}
        {draft.targetType !== "built-in" && <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">
            Email notifications{" "}
            <span className="log-alerts__form-hint">
              (alerted when blocked domains are queried — one address per line or comma-separated)
            </span>
          </label>
          <AppTextarea
            value={emailText}
            onChange={(e) => setEmailText(e.target.value)}
            onBlur={() => {
              const emails = emailText
                .split(/[\n,]/)
                .map((l) => l.trim())
                .filter((l) => l.length > 0);
              setEmailText(emails.join("\n"));
              onChange({ ...draft, notifyEmails: emails });
            }}
            placeholder={"admin@example.com\nparent@example.com"}
            rows={3}
            disabled={submitting}
            className="log-alerts__domain-textarea"
          />
          {(() => {
            const suggestions = (knownEmails ?? []).filter(
              (e) => !draft.notifyEmails.includes(e),
            );
            return suggestions.length > 0 ? (
              <div className="dns-schedules__email-suggestions">
                <span className="log-alerts__form-hint">Previously used:</span>
                {suggestions.map((email) => (
                  <button
                    key={email}
                    type="button"
                    className="dns-schedules__email-chip"
                    onClick={() => {
                      const newEmails = [...draft.notifyEmails, email];
                      setEmailText(newEmails.join("\n"));
                      onChange({ ...draft, notifyEmails: newEmails });
                    }}
                    disabled={submitting}
                  >
                    + {email}
                  </button>
                ))}
              </div>
            ) : null;
          })()}
          {draft.notifyEmails.length > 0 && smtpStatus && !smtpStatus.configured && (
            <p className="log-alerts__form-hint" style={{ color: "var(--color-warn)" }}>
              SMTP is not configured — emails will not be delivered. Add{" "}
              <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, etc. to your{" "}
              <code>.env</code> to enable email delivery.
            </p>
          )}
        </div>}

        {/* Debounce (only when emails are set and not built-in mode) */}
        {draft.targetType !== "built-in" && draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field">
            <label className="log-alerts__form-label">
              Alert debounce{" "}
              <span className="log-alerts__form-hint">(minutes)</span>
            </label>
            <AppInput
              type="number"
              min="0"
              max="1440"
              value={String(Math.round(draft.notifyDebounceSeconds / 60))}
              onChange={(e) => {
                const mins = Math.max(
                  0,
                  Math.round(Number(e.target.value) || 0),
                );
                onChange({ ...draft, notifyDebounceSeconds: mins * 60 });
              }}
              disabled={submitting}
            />
            <p className="log-alerts__form-hint">
              Minimum time between repeat emails for this schedule&apos;s alert
              rule.
            </p>
          </div>
        )}

        {/* Custom email subject template */}
        {draft.targetType !== "built-in" && draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Email subject template{" "}
              <span className="log-alerts__form-hint">
                (optional — supports {"{token}"} substitution)
              </span>
            </label>
            <AppInput
              ref={subjectInputRef}
              value={draft.notifySubjectTemplate ?? ""}
              onChange={(e) =>
                onChange({
                  ...draft,
                  notifySubjectTemplate: e.target.value || undefined,
                })
              }
              onFocus={() => setLastFocusedTemplateField("subject")}
              onDragOver={handleTemplateFieldDragOver}
              onDrop={handleSubjectDrop}
              placeholder="[Bedtime] {scheduleName} alert: {domain} blocked for {client}"
              disabled={submitting}
              maxLength={200}
            />
          </div>
        )}

        {/* Custom email message (only when emails are set and not built-in mode) */}
        {draft.targetType !== "built-in" && draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Email message{" "}
              <span className="log-alerts__form-hint">
                (optional — supports {"{token}"} substitution)
              </span>
            </label>
            <AppTextarea
              ref={messageTextareaRef}
              value={draft.notifyMessage ?? ""}
              onChange={(e) =>
                onChange({
                  ...draft,
                  notifyMessage: e.target.value || undefined,
                  notifyMessageOnly: e.target.value ? draft.notifyMessageOnly : false,
                })
              }
              onFocus={() => setLastFocusedTemplateField("body")}
              onDragOver={handleTemplateFieldDragOver}
              onDrop={handleMessageDrop}
              placeholder="Optional note to include at the top of alert emails, e.g. 'Bedtime rule — kids should be offline. {client} queried {domain} at {latestMatchAt}.'"
              rows={3}
              disabled={submitting}
            />
          </div>
        )}

        {/* Template token palette (drag chips into the fields above, or click
            to insert at the last-focused field's cursor) + live preview */}
        {draft.targetType !== "built-in" && draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <details
              open={!!(draft.notifySubjectTemplate || draft.notifyMessage)}
            >
              <summary
                style={{
                  cursor: "pointer",
                  fontSize: "0.85rem",
                  color: "var(--color-fg-muted, #888)",
                }}
              >
                Template tokens & live preview
              </summary>
              <NotificationTemplatePreview
                draft={draft}
                onChipClick={handleChipClick}
              />
            </details>
          </div>
        )}

        {/* Message-only mode (only when a custom message is set) */}
        {draft.targetType !== "built-in" && draft.notifyEmails.length > 0 && !!draft.notifyMessage && (
          <div className="log-alerts__form-field">
            <label className="dns-schedules__dow-label">
              <input
                type="checkbox"
                checked={!!draft.notifyMessageOnly}
                onChange={(e) =>
                  onChange({ ...draft, notifyMessageOnly: e.target.checked })
                }
                disabled={submitting}
              />
              <span>
                Send custom message only{" "}
                <span className="log-alerts__form-hint">
                  (replaces technical details — better for non-technical recipients)
                </span>
              </span>
            </label>
          </div>
        )}

        {/* Target nodes */}
        {availableNodeIds.length > 1 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Target nodes{" "}
              <span className="log-alerts__form-hint">
                (empty = all nodes)
              </span>
            </label>
            <div className="dns-schedules__dow-grid">
              {availableNodeIds.map((nodeId) => (
                <label key={nodeId} className="dns-schedules__dow-label">
                  <input
                    type="checkbox"
                    checked={draft.nodeIds.includes(nodeId)}
                    onChange={() => handleNodeToggle(nodeId)}
                    disabled={submitting}
                  />
                  <span>{nodeId}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="log-alerts__form-actions">
        <button
          type="button"
          className="btn btn--primary"
          onClick={onSave}
          disabled={submitting}
        >
          {submitting ? "Saving..." : isNew ? "Create Schedule" : "Save Changes"}
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={onCancel}
          disabled={submitting}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

function TemporaryOverrideForm({
  draft,
  onChange,
  onSave,
  onCancel,
  submitting,
  isNew,
  availableNodeIds,
  availableAbGroups,
  availableDomainGroups,
  tokenStatus,
  smtpStatus,
  knownEmails,
}: {
  draft: DnsTemporaryOverrideDraft;
  onChange: (draft: DnsTemporaryOverrideDraft) => void;
  onSave: (draft: DnsTemporaryOverrideDraft) => void;
  onCancel: () => void;
  submitting: boolean;
  isNew: boolean;
  availableNodeIds: string[];
  availableAbGroups: string[];
  availableDomainGroups: DomainGroup[];
  tokenStatus: DnsScheduleTokenStatus | null;
  smtpStatus?: LogAlertsSmtpStatus | null;
  knownEmails?: string[];
}) {
  const [domainEntriesText, setDomainEntriesText] = useState(
    draft.domainEntries.join("\n"),
  );
  const [emailText, setEmailText] = useState(() => draft.notifyEmails.join("\n"));
  const [durationPreset, setDurationPreset] = useState(
    draft.expiresAt ? "custom" : "until-turned-off",
  );
  const subjectInputRef = useRef<HTMLInputElement | null>(null);
  const messageTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [lastFocusedTemplateField, setLastFocusedTemplateField] = useState<
    "subject" | "body" | null
  >(null);

  useAdjustOnChange(draft.domainEntries, () => {
    setDomainEntriesText(draft.domainEntries.join("\n"));
  });

  useAdjustOnChange(draft.notifyEmails, () => {
    setEmailText(draft.notifyEmails.join("\n"));
  });

  const insertTokenIntoField = useCallback(
    (field: "subject" | "body", token: string, dropTarget?: HTMLElement) => {
      if (field === "subject") {
        const el =
          (dropTarget as HTMLInputElement | undefined) ??
          subjectInputRef.current;
        const current = draft.notifySubjectTemplate ?? "";
        const start = el?.selectionStart ?? current.length;
        const end = el?.selectionEnd ?? start;
        const next = current.slice(0, start) + token + current.slice(end);
        onChange({ ...draft, notifySubjectTemplate: next || undefined });
        queueMicrotask(() => {
          const node = subjectInputRef.current;
          if (!node) return;
          node.focus();
          const pos = start + token.length;
          node.setSelectionRange(pos, pos);
        });
        return;
      }

      const el =
        (dropTarget as HTMLTextAreaElement | undefined) ??
        messageTextareaRef.current;
      const current = draft.notifyMessage ?? "";
      const start = el?.selectionStart ?? current.length;
      const end = el?.selectionEnd ?? start;
      const next = current.slice(0, start) + token + current.slice(end);
      onChange({
        ...draft,
        notifyMessage: next || undefined,
        notifyMessageOnly: next ? draft.notifyMessageOnly : false,
      });
      queueMicrotask(() => {
        const node = messageTextareaRef.current;
        if (!node) return;
        node.focus();
        const pos = start + token.length;
        node.setSelectionRange(pos, pos);
      });
    },
    [draft, onChange],
  );

  const handleChipClick = useCallback(
    (token: string) => {
      insertTokenIntoField(lastFocusedTemplateField ?? "body", token);
    },
    [insertTokenIntoField, lastFocusedTemplateField],
  );

  const handleTemplateFieldDragOver = (e: DragEvent) => {
    if (e.dataTransfer.types.includes(TOKEN_MIME)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = "copy";
    }
  };

  const handleSubjectDrop = (e: DragEvent<HTMLInputElement>) => {
    const token = e.dataTransfer.getData(TOKEN_MIME);
    if (!token) return;
    e.preventDefault();
    insertTokenIntoField("subject", token, e.currentTarget);
  };

  const handleMessageDrop = (e: DragEvent<HTMLTextAreaElement>) => {
    const token = e.dataTransfer.getData(TOKEN_MIME);
    if (!token) return;
    e.preventDefault();
    insertTokenIntoField("body", token, e.currentTarget);
  };

  const commitDomainEntriesText = (text: string) => {
    const entries = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    setDomainEntriesText(entries.join("\n"));
    onChange({ ...draft, domainEntries: entries });
  };

  const handleNodeToggle = (nodeId: string) => {
    const next = draft.nodeIds.includes(nodeId)
      ? draft.nodeIds.filter((id) => id !== nodeId)
      : [...draft.nodeIds, nodeId];
    onChange({ ...draft, nodeIds: next });
  };

  const handleDurationPreset = (preset: string) => {
    setDurationPreset(preset);
    if (preset === "custom") {
      const expiresAt =
        draft.expiresAt ??
        new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
      onChange({ ...draft, expiresAt });
      return;
    }
    onChange({ ...draft, expiresAt: getPresetExpiration(preset) });
  };

  return (
    <div className="log-alerts__rule-form">
      <div className="log-alerts__form-grid">
        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Override name</label>
          <AppInput
            value={draft.name}
            onChange={(e) => onChange({ ...draft, name: e.target.value })}
            placeholder="e.g. YouTube break"
            disabled={submitting}
          />
        </div>

        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Enabled</label>
          <button
            type="button"
            className={`log-alerts__toggle-btn ${draft.enabled ? "log-alerts__toggle-btn--on" : "log-alerts__toggle-btn--off"}`}
            onClick={() => onChange({ ...draft, enabled: !draft.enabled })}
            disabled={submitting}
          >
            <FontAwesomeIcon
              icon={draft.enabled ? faToggleOn : faToggleOff}
            />
            <span>{draft.enabled ? "Enabled" : "Disabled"}</span>
          </button>
        </div>

        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">
            Advanced Blocking group
            {availableAbGroups.length === 0 && (
              <span className="log-alerts__form-hint">
                {" "}(case-sensitive, must match exactly)
              </span>
            )}
          </label>
          {availableAbGroups.length > 0 ? (
            <div className="logs-page__ab-group-pills">
              {availableAbGroups.map((name) => {
                const selected = draft.advancedBlockingGroupNames.includes(name);
                return (
                  <label
                    key={name}
                    className={`logs-page__ab-group-pill${selected ? " logs-page__ab-group-pill--selected" : ""}`}
                  >
                    <input
                      className="logs-page__ab-group-pill__checkbox"
                      type="checkbox"
                      checked={selected}
                      disabled={submitting}
                      onChange={(e) => {
                        const next = e.target.checked
                          ? [...draft.advancedBlockingGroupNames, name]
                          : draft.advancedBlockingGroupNames.filter((g) => g !== name);
                        onChange({ ...draft, advancedBlockingGroupNames: next });
                      }}
                    />
                    <span className="logs-page__ab-group-pill__label">
                      {name}
                    </span>
                  </label>
                );
              })}
            </div>
          ) : (
            <AppInput
              value={draft.advancedBlockingGroupNames.join(", ")}
              onChange={(e) =>
                onChange({
                  ...draft,
                  advancedBlockingGroupNames: e.target.value
                    .split(",")
                    .map((v) => v.trim())
                    .filter((v) => v.length > 0),
                })
              }
              placeholder="e.g. Florence"
              disabled={submitting}
            />
          )}
        </div>

        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Action</label>
          <div className="log-alerts__radio-group">
            {(["block", "allow"] as DnsScheduleAction[]).map((action) => (
              <label key={action} className="log-alerts__radio-label">
                <input
                  type="radio"
                  name="temporary-override-action"
                  value={action}
                  checked={draft.action === action}
                  onChange={() => onChange({ ...draft, action })}
                  disabled={submitting}
                />
                <span>
                  {action === "block" ? "Block" : "Allow"}
                </span>
              </label>
            ))}
          </div>
        </div>

        <div className="log-alerts__form-field">
          <label className="log-alerts__form-label">Duration</label>
          <select
            value={durationPreset}
            onChange={(e) => handleDurationPreset(e.target.value)}
            disabled={submitting}
          >
            <option value="one-hour">1 hour</option>
            <option value="two-hours">2 hours</option>
            <option value="until-tomorrow">Until tomorrow morning</option>
            <option value="until-turned-off">Until turned off</option>
            <option value="custom">Custom</option>
          </select>
        </div>

        {durationPreset === "custom" && (
          <div className="log-alerts__form-field">
            <label className="log-alerts__form-label">Expires at</label>
            <AppInput
              type="datetime-local"
              value={toDateTimeLocalValue(draft.expiresAt)}
              onChange={(e) =>
                onChange({
                  ...draft,
                  expiresAt: fromDateTimeLocalValue(e.target.value),
                })
              }
              disabled={submitting}
            />
          </div>
        )}

        {availableDomainGroups.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Domain Groups{" "}
              <span className="log-alerts__form-hint">
                (resolved when the evaluator applies the override)
              </span>
            </label>
            <div className="logs-page__ab-group-pills">
              {availableDomainGroups.map((dg) => {
                const selected = draft.domainGroupNames.includes(dg.name);
                return (
                  <label
                    key={dg.id}
                    className={`logs-page__ab-group-pill${selected ? " logs-page__ab-group-pill--selected" : ""}`}
                  >
                    <input
                      className="logs-page__ab-group-pill__checkbox"
                      type="checkbox"
                      checked={selected}
                      disabled={submitting}
                      onChange={() => {
                        const next = selected
                          ? draft.domainGroupNames.filter((n) => n !== dg.name)
                          : [...draft.domainGroupNames, dg.name];
                        onChange({ ...draft, domainGroupNames: next });
                      }}
                    />
                    <span className="logs-page__ab-group-pill__label">
                      {dg.name}
                    </span>
                  </label>
                );
              })}
            </div>
          </div>
        )}

        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">
            Domain entries{" "}
            <span className="log-alerts__form-hint">(one per line)</span>
          </label>
          <AppTextarea
            value={domainEntriesText}
            onChange={(e) => setDomainEntriesText(e.target.value)}
            onBlur={() => commitDomainEntriesText(domainEntriesText)}
            placeholder={"youtube.com\nm.youtube.com"}
            rows={4}
            disabled={submitting}
            className="log-alerts__domain-textarea"
          />
        </div>

        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">DNS cache flush</label>
          <label className="log-alerts__radio-label">
            <input
              type="checkbox"
              checked={draft.flushCacheOnChange}
              onChange={(e) =>
                onChange({ ...draft, flushCacheOnChange: e.target.checked })
              }
              disabled={submitting}
            />
            <span>Flush DNS cache when the override applies or ends</span>
          </label>
          {draft.flushCacheOnChange && tokenStatus?.hasCacheDelete === false && (
            <p className="log-alerts__form-hint log-alerts__form-hint--warn">
              The companion-scheduler token does not have Cache: Delete
              permission. Cache flush will be skipped.
            </p>
          )}
        </div>

        <div className="log-alerts__form-field log-alerts__form-field--wide">
          <label className="log-alerts__form-label">
            Email notifications{" "}
            <span className="log-alerts__form-hint">
              (alerted while the override is active — one address per line or comma-separated)
            </span>
          </label>
          <AppTextarea
            value={emailText}
            onChange={(e) => setEmailText(e.target.value)}
            onBlur={() => {
              const emails = emailText
                .split(/[\n,]/)
                .map((l) => l.trim())
                .filter((l) => l.length > 0);
              setEmailText(emails.join("\n"));
              onChange({ ...draft, notifyEmails: emails });
            }}
            placeholder={"admin@example.com\nparent@example.com"}
            rows={3}
            disabled={submitting}
            className="log-alerts__domain-textarea"
          />
          {(() => {
            const suggestions = (knownEmails ?? []).filter(
              (e) => !draft.notifyEmails.includes(e),
            );
            return suggestions.length > 0 ? (
              <div className="dns-schedules__email-suggestions">
                <span className="log-alerts__form-hint">Previously used:</span>
                {suggestions.map((email) => (
                  <button
                    key={email}
                    type="button"
                    className="dns-schedules__email-chip"
                    onClick={() => {
                      const newEmails = [...draft.notifyEmails, email];
                      setEmailText(newEmails.join("\n"));
                      onChange({ ...draft, notifyEmails: newEmails });
                    }}
                    disabled={submitting}
                  >
                    + {email}
                  </button>
                ))}
              </div>
            ) : null;
          })()}
          {draft.notifyEmails.length > 0 && smtpStatus && !smtpStatus.configured && (
            <p className="log-alerts__form-hint" style={{ color: "var(--color-warn)" }}>
              SMTP is not configured — emails will not be delivered. Add{" "}
              <code>SMTP_HOST</code>, <code>SMTP_PORT</code>, etc. to your{" "}
              <code>.env</code> to enable email delivery.
            </p>
          )}
        </div>

        {draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field">
            <label className="log-alerts__form-label">
              Alert debounce{" "}
              <span className="log-alerts__form-hint">(minutes)</span>
            </label>
            <AppInput
              type="number"
              min="0"
              max="1440"
              value={String(Math.round(draft.notifyDebounceSeconds / 60))}
              onChange={(e) => {
                const mins = Math.max(
                  0,
                  Math.round(Number(e.target.value) || 0),
                );
                onChange({ ...draft, notifyDebounceSeconds: mins * 60 });
              }}
              disabled={submitting}
            />
            <p className="log-alerts__form-hint">
              Minimum time between repeat emails for this override&apos;s alert
              rule.
            </p>
          </div>
        )}

        {draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Email subject template{" "}
              <span className="log-alerts__form-hint">
                (optional — supports {"{token}"} substitution)
              </span>
            </label>
            <AppInput
              ref={subjectInputRef}
              value={draft.notifySubjectTemplate ?? ""}
              onChange={(e) =>
                onChange({
                  ...draft,
                  notifySubjectTemplate: e.target.value || undefined,
                })
              }
              onFocus={() => setLastFocusedTemplateField("subject")}
              onDragOver={handleTemplateFieldDragOver}
              onDrop={handleSubjectDrop}
              placeholder="[Override] {overrideName}: {domain} blocked for {client}"
              disabled={submitting}
              maxLength={200}
            />
          </div>
        )}

        {draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Email message{" "}
              <span className="log-alerts__form-hint">
                (optional — supports {"{token}"} substitution)
              </span>
            </label>
            <AppTextarea
              ref={messageTextareaRef}
              value={draft.notifyMessage ?? ""}
              onChange={(e) =>
                onChange({
                  ...draft,
                  notifyMessage: e.target.value || undefined,
                  notifyMessageOnly: e.target.value
                    ? draft.notifyMessageOnly
                    : false,
                })
              }
              onFocus={() => setLastFocusedTemplateField("body")}
              onDragOver={handleTemplateFieldDragOver}
              onDrop={handleMessageDrop}
              placeholder="Optional note to include at the top of alert emails, e.g. 'Temporary override is active. {client} queried {domain} at {latestMatchAt}.'"
              rows={3}
              disabled={submitting}
            />
          </div>
        )}

        {draft.notifyEmails.length > 0 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <details
              open={!!(draft.notifySubjectTemplate || draft.notifyMessage)}
            >
              <summary
                style={{
                  cursor: "pointer",
                  fontSize: "0.85rem",
                  color: "var(--color-fg-muted, #888)",
                }}
              >
                Template tokens & live preview
              </summary>
              <NotificationTemplatePreview
                draft={draft}
                onChipClick={handleChipClick}
              />
            </details>
          </div>
        )}

        {draft.notifyEmails.length > 0 && !!draft.notifyMessage && (
          <div className="log-alerts__form-field">
            <label className="dns-schedules__dow-label">
              <input
                type="checkbox"
                checked={!!draft.notifyMessageOnly}
                onChange={(e) =>
                  onChange({ ...draft, notifyMessageOnly: e.target.checked })
                }
                disabled={submitting}
              />
              <span>
                Send custom message only{" "}
                <span className="log-alerts__form-hint">
                  (replaces technical details)
                </span>
              </span>
            </label>
          </div>
        )}

        {availableNodeIds.length > 1 && (
          <div className="log-alerts__form-field log-alerts__form-field--wide">
            <label className="log-alerts__form-label">
              Target nodes{" "}
              <span className="log-alerts__form-hint">
                (empty = all nodes)
              </span>
            </label>
            <div className="dns-schedules__dow-grid">
              {availableNodeIds.map((nodeId) => (
                <label key={nodeId} className="dns-schedules__dow-label">
                  <input
                    type="checkbox"
                    checked={draft.nodeIds.includes(nodeId)}
                    onChange={() => handleNodeToggle(nodeId)}
                    disabled={submitting}
                  />
                  <span>{nodeId}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      <div className="log-alerts__form-actions">
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => {
            const entries = domainEntriesText
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line.length > 0);
            const nextDraft = { ...draft, domainEntries: entries };
            setDomainEntriesText(entries.join("\n"));
            onChange(nextDraft);
            onSave(nextDraft);
          }}
          disabled={submitting}
        >
          {submitting
            ? "Saving..."
            : isNew
              ? "Create Override"
              : "Save Changes"}
        </button>
        <button
          type="button"
          className="btn btn--secondary"
          onClick={onCancel}
          disabled={submitting}
        >
          Cancel
        </button>
      </div>
    </div>
  );
}

// ── Main page ────────────────────────────────────────────────────────────────

export function AutomationPage() {
  const {
    nodes,
    advancedBlocking,
    blockingStatus,
    loadingAdvancedBlocking,
    reloadAdvancedBlocking,
  } = useTechnitiumState();
  const { pushToast } = useToast();

  // Only standalone nodes are individually targetable. In a native cluster,
  // writes go through the primary only — secondary nodes are not valid targets.
  const availableNodeIds = nodes
    .filter((n) => !n.clusterState?.type || n.clusterState.type === "Standalone")
    .map((n) => n.id);

  // ── AB group picker ──────────────────────────────────────────────────────

  const isAdvancedBlockingActive =
    blockingStatus?.nodes?.some(
      (n) => n.advancedBlockingInstalled === true && n.advancedBlockingEnabled === true,
    ) ?? false;

  const ensureAdvancedBlockingLoaded = useCallback(async () => {
    if (loadingAdvancedBlocking || advancedBlocking) return;
    await reloadAdvancedBlocking();
  }, [advancedBlocking, loadingAdvancedBlocking, reloadAdvancedBlocking]);

  const availableAbGroups = useMemo(() => {
    if (!isAdvancedBlockingActive) {
      return [];
    }
    return [
      ...new Set(
        (advancedBlocking?.nodes ?? [])
          .flatMap((n) => n.config?.groups ?? [])
          .map((g) => g.name)
          .filter(Boolean),
      ),
    ].sort();
  }, [advancedBlocking, isAdvancedBlockingActive]);

  useEffect(() => {
    if (!isAdvancedBlockingActive) {
      return;
    }
    void ensureAdvancedBlockingLoaded();
  }, [isAdvancedBlockingActive, ensureAdvancedBlockingLoaded]);

  // Domain Groups (for schedule form)
  const [availableDomainGroups, setAvailableDomainGroups] = useState<DomainGroup[]>([]);

  // SMTP status (for notification hint in form)
  const [smtpStatus, setSmtpStatus] = useState<LogAlertsSmtpStatus | null>(null);

  // Loading / data state
  const [tokenStatus, setTokenStatus] =
    useState<DnsScheduleTokenStatus | null>(null);
  const [storageStatus, setStorageStatus] =
    useState<DnsSchedulesStorageStatus | null>(null);
  const [evaluatorStatus, setEvaluatorStatus] =
    useState<DnsScheduleEvaluatorStatus | null>(null);
  const [schedules, setSchedules] = useState<DnsSchedule[]>([]);
  const [temporaryOverrides, setTemporaryOverrides] = useState<
    DnsTemporaryOverride[]
  >([]);
  const knownEmails = Array.from(
    new Set([
      ...schedules.flatMap((s) => s.notifyEmails),
      ...temporaryOverrides.flatMap((o) => o.notifyEmails ?? []),
    ]),
  ).sort();
  const [appliedState, setAppliedState] = useState<DnsScheduleStateEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Form state
  const [editingScheduleId, setEditingScheduleId] = useState<
    string | "new" | null
  >(null);
  const [formDraft, setFormDraft] = useState<DnsScheduleDraft>(DEFAULT_DRAFT);
  const [activeTab, setActiveTab] = useState<"schedules" | "temporary">(
    "schedules",
  );
  const [editingOverrideId, setEditingOverrideId] = useState<
    string | "new" | null
  >(null);
  const [overrideDraft, setOverrideDraft] =
    useState<DnsTemporaryOverrideDraft>(DEFAULT_OVERRIDE_DRAFT);
  const [submitting, setSubmitting] = useState(false);

  // Action state
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [togglingOverrideId, setTogglingOverrideId] = useState<string | null>(
    null,
  );
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deletingOverrideId, setDeletingOverrideId] = useState<string | null>(
    null,
  );
  const [cloningId, setCloningId] = useState<string | null>(null);
  const [deleteConfirmSchedule, setDeleteConfirmSchedule] = useState<DnsSchedule | null>(null);
  const [deleteConfirmOverride, setDeleteConfirmOverride] =
    useState<DnsTemporaryOverride | null>(null);
  const [evaluatorToggling, setEvaluatorToggling] = useState(false);
  const [evaluatorRunning, setEvaluatorRunning] = useState(false);
  const [lastRunResult, setLastRunResult] =
    useState<RunDnsScheduleEvaluatorResponse | null>(null);
  const [showRunResult, setShowRunResult] = useState(false);
  const [showPrecedenceNote, setShowPrecedenceNote] = useState(
    () => !isDnsOverridesPrecedenceNoteDismissed(),
  );
  const visibleRunResults =
    lastRunResult?.results.filter(shouldDisplayRunResult) ?? [];

  // Expanded schedule cards
  const [expandedIds, setExpandedIds] = useState<Set<string>>(new Set());

  const mountedRef = useRef(true);

  // ── Data loaders ─────────────────────────────────────────────────────────

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [
        tokenRes,
        storageRes,
        evalRes,
        schedulesRes,
        overridesRes,
        stateRes,
        dgRes,
        smtpRes,
      ] =
        await Promise.all([
          apiFetchStatus("/nodes/dns-schedules/token/status"),
          apiFetchStatus("/nodes/dns-schedules/storage/status"),
          apiFetchStatus("/nodes/dns-schedules/evaluator/status"),
          apiFetch("/nodes/dns-schedules/rules"),
          apiFetch("/nodes/dns-overrides/temporary"),
          apiFetchStatus("/nodes/dns-schedules/state"),
          apiFetch("/domain-groups"),
          apiFetchStatus("/nodes/log-alerts/smtp/status"),
        ]);

      if (!mountedRef.current) return;

      if (tokenRes.ok)
        setTokenStatus((await tokenRes.json()) as DnsScheduleTokenStatus);
      if (storageRes.ok)
        setStorageStatus((await storageRes.json()) as DnsSchedulesStorageStatus);
      if (evalRes.ok)
        setEvaluatorStatus(
          (await evalRes.json()) as DnsScheduleEvaluatorStatus,
        );
      if (schedulesRes.ok)
        setSchedules((await schedulesRes.json()) as DnsSchedule[]);
      if (overridesRes.ok)
        setTemporaryOverrides(
          (await overridesRes.json()) as DnsTemporaryOverride[],
        );
      if (stateRes.ok)
        setAppliedState((await stateRes.json()) as DnsScheduleStateEntry[]);
      if (dgRes.ok)
        setAvailableDomainGroups((await dgRes.json()) as DomainGroup[]);
      if (smtpRes.ok)
        setSmtpStatus((await smtpRes.json()) as LogAlertsSmtpStatus);
    } catch (e) {
      if (!mountedRef.current) return;
      const msg = e instanceof Error ? e.message : "Failed to load schedules.";
      setError(msg);
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, []);

  // Merge mount-tracking and initial load into one effect so that
  // React StrictMode's cleanup→remount cycle resets mountedRef.current = true
  // before loadAll() is called again, preventing infinite loading state.
  useEffect(() => {
    mountedRef.current = true;
    let cancelled = false;
    void (async () => {
      try {
        const [
          tokenRes,
          storageRes,
          evalRes,
          schedulesRes,
          overridesRes,
          stateRes,
          dgRes,
          smtpRes,
        ] = await Promise.all([
          apiFetchStatus("/nodes/dns-schedules/token/status"),
          apiFetchStatus("/nodes/dns-schedules/storage/status"),
          apiFetchStatus("/nodes/dns-schedules/evaluator/status"),
          apiFetch("/nodes/dns-schedules/rules"),
          apiFetch("/nodes/dns-overrides/temporary"),
          apiFetchStatus("/nodes/dns-schedules/state"),
          apiFetch("/domain-groups"),
          apiFetchStatus("/nodes/log-alerts/smtp/status"),
        ]);
        if (cancelled || !mountedRef.current) return;
        if (tokenRes.ok)
          setTokenStatus((await tokenRes.json()) as DnsScheduleTokenStatus);
        if (storageRes.ok)
          setStorageStatus(
            (await storageRes.json()) as DnsSchedulesStorageStatus,
          );
        if (evalRes.ok)
          setEvaluatorStatus(
            (await evalRes.json()) as DnsScheduleEvaluatorStatus,
          );
        if (schedulesRes.ok)
          setSchedules((await schedulesRes.json()) as DnsSchedule[]);
        if (overridesRes.ok)
          setTemporaryOverrides(
            (await overridesRes.json()) as DnsTemporaryOverride[],
          );
        if (stateRes.ok)
          setAppliedState((await stateRes.json()) as DnsScheduleStateEntry[]);
        if (dgRes.ok)
          setAvailableDomainGroups((await dgRes.json()) as DomainGroup[]);
        if (smtpRes.ok)
          setSmtpStatus((await smtpRes.json()) as LogAlertsSmtpStatus);
      } catch (e) {
        if (cancelled || !mountedRef.current) return;
        const msg = e instanceof Error ? e.message : "Failed to load schedules.";
        setError(msg);
      } finally {
        if (!cancelled && mountedRef.current) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
      mountedRef.current = false;
    };
  }, []);

  const [revalidatingToken, setRevalidatingToken] = useState(false);

  const handleRevalidateToken = useCallback(async () => {
    setRevalidatingToken(true);
    try {
      await apiFetch("/nodes/dns-schedules/token/revalidate", { method: "POST" });
      // Poll until validation completes (valid transitions away from null)
      for (let i = 0; i < 20; i++) {
        await new Promise((r) => setTimeout(r, 500));
        const res = await apiFetchStatus("/nodes/dns-schedules/token/status");
        if (!res.ok || !mountedRef.current) break;
        const status = (await res.json()) as DnsScheduleTokenStatus;
        if (mountedRef.current) setTokenStatus(status);
        if (status.valid !== null) break;
      }
    } catch {
      // ignore — stale UI is acceptable
    } finally {
      if (mountedRef.current) setRevalidatingToken(false);
    }
  }, []);

  const refreshEvaluatorStatus = useCallback(async () => {
    try {
      const res = await apiFetchStatus("/nodes/dns-schedules/evaluator/status");
      if (res.ok && mountedRef.current) {
        setEvaluatorStatus((await res.json()) as DnsScheduleEvaluatorStatus);
      }
    } catch {
      // ignore
    }
  }, []);

  const refreshAppliedState = useCallback(async () => {
    try {
      const res = await apiFetchStatus("/nodes/dns-schedules/state");
      if (res.ok && mountedRef.current) {
        setAppliedState((await res.json()) as DnsScheduleStateEntry[]);
      }
    } catch {
      // ignore
    }
  }, []);

  // ── Form handlers ─────────────────────────────────────────────────────────

  const handleNewSchedule = () => {
    setEditingOverrideId(null);
    setActiveTab("schedules");
    setFormDraft({ ...DEFAULT_DRAFT });
    setEditingScheduleId("new");
  };

  const handleEditSchedule = (schedule: DnsSchedule) => {
    setFormDraft({
      name: schedule.name,
      enabled: schedule.enabled,
      targetType: schedule.targetType ?? "advanced-blocking",
      advancedBlockingGroupNames: schedule.advancedBlockingGroupNames ?? [],
      action: schedule.action,
      domainEntries: schedule.domainEntries,
      domainGroupNames: schedule.domainGroupNames ?? [],
      flushCacheOnChange: schedule.flushCacheOnChange ?? false,
      notifyEmails: schedule.notifyEmails ?? [],
      notifyDebounceSeconds: schedule.notifyDebounceSeconds ?? 300,
      notifyMessage: schedule.notifyMessage,
      notifyMessageOnly: schedule.notifyMessageOnly,
      notifySubjectTemplate: schedule.notifySubjectTemplate,
      daysOfWeek: schedule.daysOfWeek,
      startTime: schedule.startTime,
      endTime: schedule.endTime,
      timezone: schedule.timezone,
      nodeIds: schedule.nodeIds,
    });
    setEditingScheduleId(schedule.id);
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.add(schedule.id);
      return next;
    });
  };

  const handleCancelForm = () => {
    setEditingScheduleId(null);
  };

  const handleNewOverride = () => {
    setEditingScheduleId(null);
    setActiveTab("temporary");
    setOverrideDraft({
      ...DEFAULT_OVERRIDE_DRAFT,
      expiresAt: getPresetExpiration("two-hours"),
    });
    setEditingOverrideId("new");
  };

  const handleEditOverride = (override: DnsTemporaryOverride) => {
    setEditingScheduleId(null);
    setActiveTab("temporary");
    setOverrideDraft({
      name: override.name,
      enabled: override.enabled,
      advancedBlockingGroupNames: override.advancedBlockingGroupNames ?? [],
      action: override.action,
      domainEntries: override.domainEntries ?? [],
      domainGroupNames: override.domainGroupNames ?? [],
      flushCacheOnChange: override.flushCacheOnChange ?? true,
      notifyEmails: override.notifyEmails ?? [],
      notifyDebounceSeconds: override.notifyDebounceSeconds ?? 300,
      notifyMessage: override.notifyMessage,
      notifyMessageOnly: override.notifyMessageOnly,
      notifySubjectTemplate: override.notifySubjectTemplate,
      nodeIds: override.nodeIds ?? [],
      expiresAt: override.expiresAt ?? null,
    });
    setEditingOverrideId(override.id);
    setExpandedIds((prev) => {
      const next = new Set(prev);
      next.add(override.id);
      return next;
    });
  };

  const handleCancelOverrideForm = () => {
    setEditingOverrideId(null);
  };

  const handleSaveSchedule = async () => {
    if (!formDraft.name.trim()) {
      pushToast({ message: "Schedule name is required.", tone: "info", timeout: 4000 });
      return;
    }
    if (
      formDraft.targetType !== "built-in" &&
      formDraft.advancedBlockingGroupNames.length === 0
    ) {
      pushToast({
        message: "At least one Advanced Blocking group is required.",
        tone: "info",
        timeout: 4000,
      });
      return;
    }
    if (formDraft.domainEntries.length === 0 && formDraft.domainGroupNames.length === 0) {
      pushToast({
        message: "At least one domain entry or Domain Group is required.",
        tone: "info",
        timeout: 4000,
      });
      return;
    }
    if (formDraft.startTime === formDraft.endTime) {
      pushToast({
        message: "Start time and end time cannot be the same.",
        tone: "info",
        timeout: 4000,
      });
      return;
    }

    setSubmitting(true);
    try {
      const isNew = editingScheduleId === "new";
      const url = isNew
        ? "/nodes/dns-schedules/rules"
        : `/nodes/dns-schedules/rules/${editingScheduleId}`;
      const method = isNew ? "POST" : "PATCH";

      const res = await apiFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formDraft),
      });

      if (!res.ok) {
        const msg = await readApiErrorMessage(
          res,
          `Failed to ${isNew ? "create" : "update"} schedule (${res.status}).`,
        );
        throw new Error(msg);
      }

      const saved = (await res.json()) as DnsSchedule;
      if (isNew) {
        setSchedules((prev) => [saved, ...prev]);
      } else {
        setSchedules((prev) =>
          prev.map((s) => (s.id === saved.id ? saved : s)),
        );
      }

      setEditingScheduleId(null);
      pushToast({
        message: `Schedule "${saved.name}" ${isNew ? "created" : "updated"}.`,
        tone: "success",
        timeout: 3000,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Save failed.";
      pushToast({ message: msg, tone: "error", timeout: 6000 });
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveOverride = async (draft: DnsTemporaryOverrideDraft) => {
    if (!draft.name.trim()) {
      pushToast({ message: "Override name is required.", tone: "info", timeout: 4000 });
      return;
    }
    if (draft.advancedBlockingGroupNames.length === 0) {
      pushToast({
        message: "At least one Advanced Blocking group is required.",
        tone: "info",
        timeout: 4000,
      });
      return;
    }
    if (draft.domainEntries.length === 0 && draft.domainGroupNames.length === 0) {
      pushToast({
        message: "At least one domain entry or Domain Group is required.",
        tone: "info",
        timeout: 4000,
      });
      return;
    }
    if (draft.expiresAt && isExpired(draft.expiresAt)) {
      pushToast({
        message: "Expiration must be in the future.",
        tone: "info",
        timeout: 4000,
      });
      return;
    }

    setSubmitting(true);
    try {
      const isNew = editingOverrideId === "new";
      const url = isNew
        ? "/nodes/dns-overrides/temporary"
        : `/nodes/dns-overrides/temporary/${editingOverrideId}`;
      const method = isNew ? "POST" : "PATCH";

      const res = await apiFetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });

      if (!res.ok) {
        const msg = await readApiErrorMessage(
          res,
          `Failed to ${isNew ? "create" : "update"} override (${res.status}).`,
        );
        throw new Error(msg);
      }

      const saved = (await res.json()) as DnsTemporaryOverride;
      if (isNew) {
        setTemporaryOverrides((prev) => [saved, ...prev]);
      } else {
        setTemporaryOverrides((prev) =>
          prev.map((o) => (o.id === saved.id ? saved : o)),
        );
      }

      setEditingOverrideId(null);
      await runEvaluatorForMutation();
      pushToast({
        message: `Override "${saved.name}" ${isNew ? "created" : "updated"} and applied.`,
        tone: "success",
        timeout: 3500,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Save failed.";
      pushToast({ message: msg, tone: "error", timeout: 6000 });
    } finally {
      setSubmitting(false);
    }
  };

  // ── Toggle enabled ────────────────────────────────────────────────────────

  const handleToggleEnabled = async (schedule: DnsSchedule) => {
    setTogglingId(schedule.id);
    try {
      const res = await apiFetch(
        `/nodes/dns-schedules/rules/${schedule.id}/enabled`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: !schedule.enabled }),
        },
      );
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Failed to toggle schedule.");
        throw new Error(msg);
      }
      const updated = (await res.json()) as DnsSchedule;
      setSchedules((prev) => prev.map((s) => (s.id === updated.id ? updated : s)));
      pushToast({
        message: `"${updated.name}" ${updated.enabled ? "enabled" : "disabled"}.`,
        tone: "success",
        timeout: 2500,
      });
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Toggle failed.",
        tone: "error",
        timeout: 4000,
      });
    } finally {
      setTogglingId(null);
    }
  };

  const handleToggleOverrideEnabled = async (
    override: DnsTemporaryOverride,
    nextEnabled = !override.enabled,
  ) => {
    setTogglingOverrideId(override.id);
    try {
      const res = await apiFetch(
        `/nodes/dns-overrides/temporary/${override.id}/enabled`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: nextEnabled }),
        },
      );
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Failed to toggle override.");
        throw new Error(msg);
      }
      const updated = (await res.json()) as DnsTemporaryOverride;
      setTemporaryOverrides((prev) =>
        prev.map((o) => (o.id === updated.id ? updated : o)),
      );
      await runEvaluatorForMutation();
      pushToast({
        message: `"${updated.name}" ${updated.enabled ? "enabled" : "ended"}.`,
        tone: "success",
        timeout: 3000,
      });
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Toggle failed.",
        tone: "error",
        timeout: 4000,
      });
    } finally {
      setTogglingOverrideId(null);
    }
  };

  // ── Delete ────────────────────────────────────────────────────────────────

  const handleDeleteSchedule = (schedule: DnsSchedule) => {
    setDeleteConfirmSchedule(schedule);
  };

  const handleDeleteOverride = (override: DnsTemporaryOverride) => {
    if (appliedScheduleIds.has(override.id)) {
      pushToast({
        message:
          "End the override first so the evaluator can remove its applied entries, then delete it.",
        tone: "info",
        timeout: 5000,
      });
      return;
    }
    setDeleteConfirmOverride(override);
  };

  const executeDeleteSchedule = async () => {
    const schedule = deleteConfirmSchedule;
    if (!schedule) return;
    setDeleteConfirmSchedule(null);
    setDeletingId(schedule.id);
    try {
      const res = await apiFetch(`/nodes/dns-schedules/rules/${schedule.id}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Delete failed.");
        throw new Error(msg);
      }
      setSchedules((prev) => prev.filter((s) => s.id !== schedule.id));
      setAppliedState((prev) =>
        prev.filter((e) => e.scheduleId !== schedule.id),
      );
      if (editingScheduleId === schedule.id) {
        setEditingScheduleId(null);
      }
      pushToast({
        message: `Schedule "${schedule.name}" deleted.`,
        tone: "success",
        timeout: 3000,
      });
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Delete failed.",
        tone: "error",
        timeout: 4000,
      });
    } finally {
      setDeletingId(null);
    }
  };

  const executeDeleteOverride = async () => {
    const override = deleteConfirmOverride;
    if (!override) return;
    setDeleteConfirmOverride(null);
    setDeletingOverrideId(override.id);
    try {
      const res = await apiFetch(
        `/nodes/dns-overrides/temporary/${override.id}`,
        {
          method: "DELETE",
        },
      );
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Delete failed.");
        throw new Error(msg);
      }
      setTemporaryOverrides((prev) => prev.filter((o) => o.id !== override.id));
      if (editingOverrideId === override.id) {
        setEditingOverrideId(null);
      }
      pushToast({
        message: `Override "${override.name}" deleted.`,
        tone: "success",
        timeout: 3000,
      });
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Delete failed.",
        tone: "error",
        timeout: 4000,
      });
    } finally {
      setDeletingOverrideId(null);
    }
  };

  // ── Clone ──────────────────────────────────────────────────────────────────

  const handleCloneSchedule = async (schedule: DnsSchedule) => {
    setCloningId(schedule.id);
    try {
      const draft: DnsScheduleDraft = {
        name: `Copy of ${schedule.name}`,
        enabled: false,
        targetType: schedule.targetType,
        advancedBlockingGroupNames: [...schedule.advancedBlockingGroupNames],
        action: schedule.action,
        domainEntries: [...schedule.domainEntries],
        domainGroupNames: [...(schedule.domainGroupNames ?? [])],
        daysOfWeek: [...schedule.daysOfWeek],
        startTime: schedule.startTime,
        endTime: schedule.endTime,
        timezone: schedule.timezone,
        nodeIds: [...schedule.nodeIds],
        flushCacheOnChange: schedule.flushCacheOnChange,
        notifyEmails: [...(schedule.notifyEmails ?? [])],
        notifyDebounceSeconds: schedule.notifyDebounceSeconds,
        notifyMessage: schedule.notifyMessage,
        notifyMessageOnly: schedule.notifyMessageOnly,
        notifySubjectTemplate: schedule.notifySubjectTemplate,
      };
      const res = await apiFetch("/nodes/dns-schedules/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Clone failed.");
        throw new Error(msg);
      }
      const cloned = (await res.json()) as DnsSchedule;
      setSchedules((prev) => [cloned, ...prev]);
      handleEditSchedule(cloned);
      pushToast({
        message: `Cloned as "${cloned.name}". Rename and save to keep changes.`,
        tone: "success",
        timeout: 4000,
      });
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Clone failed.",
        tone: "error",
        timeout: 4000,
      });
    } finally {
      setCloningId(null);
    }
  };

  const handleCloneOverride = async (override: DnsTemporaryOverride) => {
    setCloningId(override.id);
    try {
      const draft: DnsTemporaryOverrideDraft = {
        name: `Copy of ${override.name}`,
        enabled: false,
        advancedBlockingGroupNames: [
          ...(override.advancedBlockingGroupNames ?? []),
        ],
        action: override.action,
        domainEntries: [...(override.domainEntries ?? [])],
        domainGroupNames: [...(override.domainGroupNames ?? [])],
        nodeIds: [...(override.nodeIds ?? [])],
        flushCacheOnChange: override.flushCacheOnChange,
        notifyEmails: [...(override.notifyEmails ?? [])],
        notifyDebounceSeconds: override.notifyDebounceSeconds ?? 300,
        notifyMessage: override.notifyMessage,
        notifyMessageOnly: override.notifyMessageOnly,
        notifySubjectTemplate: override.notifySubjectTemplate,
        expiresAt: override.expiresAt ?? null,
      };
      const res = await apiFetch("/nodes/dns-overrides/temporary", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(draft),
      });
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Clone failed.");
        throw new Error(msg);
      }
      const cloned = (await res.json()) as DnsTemporaryOverride;
      setTemporaryOverrides((prev) => [cloned, ...prev]);
      handleEditOverride(cloned);
      pushToast({
        message: `Cloned as "${cloned.name}". Rename and save to keep changes.`,
        tone: "success",
        timeout: 4000,
      });
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Clone failed.",
        tone: "error",
        timeout: 4000,
      });
    } finally {
      setCloningId(null);
    }
  };

  // ── Evaluator controls ────────────────────────────────────────────────────

  const handleToggleEvaluator = async () => {
    if (!evaluatorStatus) return;
    setEvaluatorToggling(true);
    try {
      const res = await apiFetch("/nodes/dns-schedules/evaluator/enabled", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: !evaluatorStatus.enabled }),
      });
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Failed to toggle evaluator.");
        throw new Error(msg);
      }
      const updated = (await res.json()) as DnsScheduleEvaluatorStatus;
      setEvaluatorStatus(updated);
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Toggle failed.",
        tone: "error",
        timeout: 4000,
      });
    } finally {
      setEvaluatorToggling(false);
    }
  };

  const handleRunEvaluator = async (dryRun: boolean) => {
    setEvaluatorRunning(true);
    setShowRunResult(false);
    try {
      const res = await apiFetch("/nodes/dns-schedules/evaluator/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dryRun }),
      });
      if (!res.ok) {
        const msg = await readApiErrorMessage(res, "Evaluator run failed.");
        throw new Error(msg);
      }
      const result = (await res.json()) as RunDnsScheduleEvaluatorResponse;
      setLastRunResult(result);
      setShowRunResult(true);
      const incomplete = getIncompleteRunDetail(result);
      pushToast({
        message: incomplete
          ? `Evaluator incomplete: ${incomplete}`
          : dryRun
          ? `Dry run complete: ${result.evaluatedSchedules} source(s) evaluated.`
          : `Evaluator ran: ${result.applied} applied, ${result.removed} removed.`,
        tone: incomplete ? "error" : "success",
        timeout: incomplete ? 6000 : 4000,
      });
      await Promise.all([refreshEvaluatorStatus(), refreshAppliedState()]);
    } catch (e) {
      pushToast({
        message: e instanceof Error ? e.message : "Run failed.",
        tone: "error",
        timeout: 5000,
      });
    } finally {
      setEvaluatorRunning(false);
    }
  };

  const runEvaluatorForMutation = async () => {
    const res = await apiFetch("/nodes/dns-schedules/evaluator/run", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dryRun: false }),
    });
    if (!res.ok) {
      const msg = await readApiErrorMessage(res, "Evaluator run failed.");
      throw new Error(msg);
    }
    const result = (await res.json()) as RunDnsScheduleEvaluatorResponse;
    setLastRunResult(result);
    setShowRunResult(true);
    await Promise.all([refreshEvaluatorStatus(), refreshAppliedState()]);
    const incomplete = getIncompleteRunDetail(result);
    if (incomplete) {
      throw new Error(`Saved, but DNS changes are incomplete: ${incomplete}`);
    }
  };

  // ── Derived ──────────────────────────────────────────────────────────────

  const appliedScheduleIds = new Set(appliedState.map((e) => e.scheduleId));

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <section className="log-alerts">
      <header className="log-alerts__header">
        <div className="log-alerts__header-title">
          <h1>
            <FontAwesomeIcon icon={faBolt} className="log-alerts__header-icon" />
            DNS Overrides
          </h1>
          <p className="log-alerts__header-desc">
            Recurring schedules and temporary overrides that add or remove
            Advanced Blocking entries for parental controls, quiet hours, and
            one-off policy changes.
          </p>
        </div>
        <div className="log-alerts__header-actions">
          <button
            type="button"
            className="btn btn--secondary btn--sm"
            onClick={() => void loadAll()}
            disabled={loading}
            title="Refresh"
          >
            <FontAwesomeIcon
              icon={faRotate}
              className={loading ? "fa-spin" : ""}
            />
            Refresh
          </button>
          {editingScheduleId === null && editingOverrideId === null && (
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={
                activeTab === "schedules" ? handleNewSchedule : handleNewOverride
              }
            >
              <FontAwesomeIcon icon={faPlus} />
              {activeTab === "schedules" ? "New Schedule" : "New Override"}
            </button>
          )}
        </div>
      </header>

      {error && (
        <div className="log-alerts__error-banner">
          <FontAwesomeIcon icon={faExclamationTriangle} /> {error}
        </div>
      )}

      <TokenStatusCard
        tokenStatus={tokenStatus}
        storageStatus={storageStatus}
        onRevalidate={() => void handleRevalidateToken()}
        revalidating={revalidatingToken}
      />
      <GroupCredentialStatusBanner
        credentials={tokenStatus?.groups}
        title="Schedule credential groups need attention"
      />

      <div className="dns-overrides__tabs" role="tablist" aria-label="DNS Overrides">
        <button
          type="button"
          className={`dns-overrides__tab ${activeTab === "schedules" ? "dns-overrides__tab--active" : ""}`}
          onClick={() => {
            setActiveTab("schedules");
            setEditingOverrideId(null);
          }}
        >
          Schedules <span>{schedules.length}</span>
        </button>
        <button
          type="button"
          className={`dns-overrides__tab ${activeTab === "temporary" ? "dns-overrides__tab--active" : ""}`}
          onClick={() => {
            setActiveTab("temporary");
            setEditingScheduleId(null);
          }}
        >
          Temporary <span>{temporaryOverrides.length}</span>
        </button>
      </div>

      {showPrecedenceNote && (
        <div className="dns-overrides__behavior-note">
          <FontAwesomeIcon
            icon={faCircleInfo}
            className="dns-overrides__behavior-note-icon"
          />
          <div className="dns-overrides__behavior-note-body">
            <strong>How precedence works:</strong> Schedules are the recurring
            baseline. Temporary overrides apply immediately and stay active
            until they expire or you end them. The evaluator removes an entry
            only when no active schedule or temporary override still requires
            that same group, action, and domain.
          </div>
          <button
            type="button"
            className="dns-overrides__behavior-note-dismiss"
            onClick={() => {
              setShowPrecedenceNote(false);
              rememberDnsOverridesPrecedenceNoteDismissed();
            }}
            aria-label="Dismiss precedence note"
            title="Dismiss"
          >
            <FontAwesomeIcon icon={faXmark} />
          </button>
        </div>
      )}

      {/* Evaluator panel */}
      <div className="log-alerts__evaluator-card">
        <div className="log-alerts__evaluator-header">
          <h2 className="log-alerts__evaluator-title">Override Evaluator</h2>
          <div className="log-alerts__evaluator-controls">
            <button
              type="button"
              className={`log-alerts__toggle-btn ${(evaluatorStatus?.enabled ?? false) ? "log-alerts__toggle-btn--on" : "log-alerts__toggle-btn--off"}`}
              onClick={() => void handleToggleEvaluator()}
              disabled={evaluatorToggling || !evaluatorStatus}
              title={evaluatorStatus?.enabled ? "Disable evaluator" : "Enable evaluator"}
            >
              <FontAwesomeIcon
                icon={evaluatorStatus?.enabled ? faToggleOn : faToggleOff}
              />
              <span>{evaluatorStatus?.enabled ? "Enabled" : "Disabled"}</span>
            </button>
            <button
              type="button"
              className="btn btn--secondary btn--sm"
              onClick={() => void handleRunEvaluator(true)}
              disabled={evaluatorRunning || !evaluatorStatus}
              title="Dry run — checks which override sources would change without making any changes"
            >
              <FontAwesomeIcon icon={evaluatorRunning ? faRotate : faPlay} className={evaluatorRunning ? "fa-spin" : ""} />
              Dry Run
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              onClick={() => void handleRunEvaluator(false)}
              disabled={evaluatorRunning || !evaluatorStatus}
              title="Run evaluator now — applies/removes entries as needed"
            >
              <FontAwesomeIcon icon={evaluatorRunning ? faRotate : faBolt} className={evaluatorRunning ? "fa-spin" : ""} />
              Run Now
            </button>
          </div>
        </div>

        {evaluatorStatus && (
          <div className="log-alerts__evaluator-meta">
            <span>
              Interval:{" "}
              <strong>{Math.round(evaluatorStatus.intervalMs / 1000)}s</strong>
            </span>
            <span>
              Token:{" "}
              <strong>
                {evaluatorStatus.tokenReady ? (
                  <span className="log-alerts__ok">
                    <FontAwesomeIcon icon={faCheck} /> Ready
                  </span>
                ) : (
                  <span className="log-alerts__warn">Not ready</span>
                )}
              </strong>
            </span>
            <span>
              Last run:{" "}
              <strong>{formatLocalDateTime(evaluatorStatus.lastRunAt)}</strong>
            </span>
            <span className={evaluatorStatus.pendingRecoveryCount > 0 ? "log-alerts__warn" : undefined}>
              DNS changes awaiting recovery: <strong>{evaluatorStatus.pendingRecoveryCount ?? 0}</strong>
            </span>
            {evaluatorStatus.lastRunError && (
              <span className="log-alerts__warn">
                Error: {evaluatorStatus.lastRunError}
              </span>
            )}
          </div>
        )}

        {showRunResult && lastRunResult && (
          <div className="dns-schedules__run-result">
            <div className="dns-schedules__run-result-summary">
              {lastRunResult.dryRun && <span className="dns-schedules__dry-run-badge">Dry Run</span>}
              <span>{lastRunResult.evaluatedSchedules} source(s) evaluated</span>
              <span>{lastRunResult.applied} applied</span>
              <span>{lastRunResult.removed} removed</span>
              <span>{lastRunResult.skipped} skipped</span>
              {lastRunResult.errored > 0 && (
                <span className="log-alerts__warn">{lastRunResult.errored} error(s)</span>
              )}
            </div>
            {visibleRunResults.length > 0 && (
              <table className="dns-schedules__run-table">
                <thead>
                  <tr>
                    <th>Source</th>
                    <th>Node</th>
                    <th>Action</th>
                    <th>Detail</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRunResults.map((r, i) => (
                    <tr
                      key={i}
                      className={
                        r.action === "error"
                          ? "dns-schedules__run-row--error"
                          : isDeferredRunResult(r)
                            ? "dns-schedules__run-row--deferred"
                            : ""
                      }
                    >
                      <td>{r.scheduleName}</td>
                      <td>{r.nodeId}</td>
                      <td>
                        <span
                          className={`dns-schedules__action-badge dns-schedules__action-badge--${r.action}`}
                        >
                          {r.action}
                        </span>
                      </td>
                      <td>{formatRunResultDetail(r)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <button
              type="button"
              className="btn btn--ghost btn--xs"
              onClick={() => setShowRunResult(false)}
            >
              Dismiss
            </button>
          </div>
        )}
      </div>

      {activeTab === "schedules" && (
        <>
          {/* New schedule form */}
          {editingScheduleId === "new" && (
            <div className="log-alerts__rule-card log-alerts__rule-card--new">
              <h3 className="log-alerts__rule-card-title">New Schedule</h3>
              <ScheduleForm
                draft={formDraft}
                onChange={setFormDraft}
                onSave={() => void handleSaveSchedule()}
                onCancel={handleCancelForm}
                submitting={submitting}
                isNew={true}
                availableNodeIds={availableNodeIds}
                availableAbGroups={availableAbGroups}
                availableDomainGroups={availableDomainGroups}
                smtpStatus={smtpStatus}
                knownEmails={knownEmails}
                tokenStatus={tokenStatus}
              />
            </div>
          )}

          {/* Schedules list */}
          <div className="log-alerts__rules-section">
        <div className="log-alerts__rules-header">
          <h2 className="log-alerts__rules-title">
            Schedules ({schedules.length})
          </h2>
        </div>

        {loading && (
          <div className="log-alerts__loading">Loading schedules...</div>
        )}

        {!loading && schedules.length === 0 && editingScheduleId !== "new" && (
          <div className="log-alerts__empty">
            <FontAwesomeIcon icon={faCircleInfo} />
            <p>No schedules configured yet. Create one to get started.</p>
          </div>
        )}

        {schedules.map((schedule) => {
          const isExpanded = expandedIds.has(schedule.id);
          const isEditing = editingScheduleId === schedule.id;
          const isApplied = appliedScheduleIds.has(schedule.id);
          const appliedNodes = appliedState
            .filter((e) => e.scheduleId === schedule.id)
            .map((e) => e.nodeId);
          const activeNodeScope = formatNodeScope(schedule.nodeIds);
          const showAppliedVia = shouldShowAppliedVia(
            schedule.nodeIds,
            appliedNodes,
          );

          return (
            <div
              key={schedule.id}
              className={`log-alerts__rule-card ${isApplied ? "dns-schedules__rule-card--active" : ""}`}
            >
              <div className="log-alerts__rule-card-header">
                <div className="log-alerts__rule-card-info">
                  <span className="log-alerts__rule-name">{schedule.name}</span>
                  {isApplied && (
                    <span
                      className="dns-schedules__active-badge"
                      title={
                        showAppliedVia
                          ? `Active for: ${activeNodeScope}; applied via: ${appliedNodes.join(", ")}`
                          : `Active for: ${activeNodeScope}`
                      }
                    >
                      <FontAwesomeIcon icon={faBolt} /> Active
                    </span>
                  )}
                  <span className="log-alerts__rule-meta">
                    {schedule.targetType === "built-in"
                      ? "Built-in"
                      : (schedule.advancedBlockingGroupNames ?? []).join(", ") || "—"}{" "}
                    &middot;{" "}
                    {schedule.action === "block" ? "Block" : "Allow"} &middot;{" "}
                    {formatDaysOfWeek(schedule.daysOfWeek)} &middot;{" "}
                    {formatTimeWindow(schedule.startTime, schedule.endTime)} &middot;{" "}
                    {schedule.timezone} &middot;{" "}
                    {schedule.domainEntries.length} entr
                    {schedule.domainEntries.length === 1 ? "y" : "ies"}
                    {(schedule.domainGroupNames?.length ?? 0) > 0
                      ? ` · ${schedule.domainGroupNames.length} group${schedule.domainGroupNames.length === 1 ? "" : "s"}`
                      : ""}
                    {(schedule.notifyEmails?.length ?? 0) > 0
                      ? ` · ${schedule.notifyEmails.length} email${schedule.notifyEmails.length === 1 ? "" : "s"}`
                      : ""}
                    {schedule.nodeIds.length > 0
                      ? ` · nodes: ${schedule.nodeIds.join(", ")}`
                      : ""}
                  </span>
                </div>

                <div className="log-alerts__rule-card-actions">
                  <button
                    type="button"
                    className={`log-alerts__toggle-btn log-alerts__toggle-btn--sm ${schedule.enabled ? "log-alerts__toggle-btn--on" : "log-alerts__toggle-btn--off"}`}
                    onClick={() => void handleToggleEnabled(schedule)}
                    disabled={togglingId === schedule.id}
                    title={schedule.enabled ? "Disable schedule" : "Enable schedule"}
                  >
                    <FontAwesomeIcon
                      icon={
                        togglingId === schedule.id
                          ? faRotate
                          : schedule.enabled
                            ? faToggleOn
                            : faToggleOff
                      }
                      className={togglingId === schedule.id ? "fa-spin" : ""}
                    />{" "}
                    <span className="dns-schedules__toggle-label">
                      {togglingId === schedule.id
                        ? ""
                        : schedule.enabled
                          ? "Enabled"
                          : "Disabled"}
                    </span>
                  </button>

                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      if (isEditing) {
                        handleCancelForm();
                      } else {
                        handleEditSchedule(schedule);
                      }
                    }}
                  >
                    {isEditing ? "Cancel" : "Edit"}
                  </button>

                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => void handleCloneSchedule(schedule)}
                    disabled={cloningId === schedule.id}
                    title="Clone schedule"
                  >
                    <FontAwesomeIcon
                      icon={cloningId === schedule.id ? faRotate : faCopy}
                      className={cloningId === schedule.id ? "fa-spin" : ""}
                    />
                  </button>

                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => void handleDeleteSchedule(schedule)}
                    disabled={
                      deletingId === schedule.id ||
                      schedule.enabled ||
                      appliedScheduleIds.has(schedule.id)
                    }
                    title={
                      schedule.enabled || appliedScheduleIds.has(schedule.id)
                        ? "Disable the schedule and let the evaluator remove it before deleting"
                        : "Delete schedule"
                    }
                  >
                    <FontAwesomeIcon
                      icon={deletingId === schedule.id ? faRotate : faTrash}
                      className={deletingId === schedule.id ? "fa-spin" : ""}
                    />
                  </button>

                  <button
                    type="button"
                    className="btn btn--ghost btn--sm"
                    onClick={() => {
                      setExpandedIds((prev) => {
                        const next = new Set(prev);
                        if (next.has(schedule.id)) {
                          next.delete(schedule.id);
                        } else {
                          next.add(schedule.id);
                        }
                        return next;
                      });
                    }}
                    title={isExpanded ? "Collapse" : "Expand"}
                  >
                    <FontAwesomeIcon
                      icon={isExpanded ? faChevronUp : faChevronDown}
                    />
                  </button>
                </div>
              </div>

              {isExpanded && !isEditing && (
                <div className="dns-schedules__rule-detail">
                  <div className="dns-schedules__detail-grid">
                    <div>
                      {schedule.targetType === "built-in" ? (
                        <><strong>Target:</strong> Built-in blocking (all clients)</>
                      ) : (
                        <><strong>Group{(schedule.advancedBlockingGroupNames?.length ?? 0) > 1 ? "s" : ""}:</strong> {(schedule.advancedBlockingGroupNames ?? []).join(", ") || "—"}</>
                      )}
                    </div>
                    <div>
                      <strong>Action:</strong>{" "}
                      {schedule.action === "block" ? "Block" : "Allow"}
                    </div>
                    <div>
                      <strong>Days:</strong> {formatDaysOfWeek(schedule.daysOfWeek)}
                    </div>
                    <div>
                      <strong>Window:</strong>{" "}
                      {formatTimeWindow(schedule.startTime, schedule.endTime)}
                    </div>
                    <div>
                      <strong>Timezone:</strong> {schedule.timezone}
                    </div>
                    <div>
                      <strong>Nodes:</strong> {activeNodeScope}
                    </div>
                    <div>
                      <strong>Cache flush:</strong>{" "}
                      {schedule.flushCacheOnChange ? "On change" : "Disabled"}
                    </div>
                    <div>
                      <strong>Notifications:</strong>{" "}
                      {(schedule.notifyEmails?.length ?? 0) > 0 ? (
                        <>
                          {schedule.notifyEmails.join(", ")}{" "}
                          <span className="log-alerts__rule-meta">
                            (debounce:{" "}
                            {Math.round(schedule.notifyDebounceSeconds / 60)} min)
                          </span>
                        </>
                      ) : (
                        <span className="log-alerts__rule-meta">None</span>
                      )}
                    </div>
                    {schedule.notifyMessage && (
                      <div>
                        <strong>Email message:</strong>{" "}
                        <span className="log-alerts__rule-meta">{schedule.notifyMessage}</span>
                        <span className="dns-schedules__message-mode-badge">
                          {schedule.notifyMessageOnly
                            ? "message only"
                            : "with technical details"}
                        </span>
                      </div>
                    )}
                  </div>
                  {(schedule.domainGroupNames?.length ?? 0) > 0 && (
                    <div className="dns-schedules__entries-list">
                      <strong>Domain Groups ({schedule.domainGroupNames.length}):</strong>
                      <ul>
                        {schedule.domainGroupNames.map((name) => (
                          <li key={name}>
                            <code>{name}</code>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="dns-schedules__entries-list">
                    <strong>Domain entries ({schedule.domainEntries.length}):</strong>
                    <ul>
                      {schedule.domainEntries.map((entry) => (
                        <li key={entry}>
                          <code>{entry}</code>
                        </li>
                      ))}
                    </ul>
                  </div>
                  {isApplied && (
                    <div className="dns-schedules__applied-nodes">
                      <FontAwesomeIcon
                        icon={faBolt}
                        className="dns-schedules__applied-nodes-icon"
                      />
                      <div className="dns-schedules__applied-nodes-body">
                        <div>
                          <strong>Currently active for:</strong>{" "}
                          {activeNodeScope}
                        </div>
                        {showAppliedVia && (
                          <div className="dns-schedules__applied-via">
                            <strong>Applied via:</strong>{" "}
                            {appliedNodes.join(", ")}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {isEditing && (
                <ScheduleForm
                  draft={formDraft}
                  onChange={setFormDraft}
                  onSave={() => void handleSaveSchedule()}
                  onCancel={handleCancelForm}
                  submitting={submitting}
                  isNew={false}
                  availableNodeIds={availableNodeIds}
                  availableAbGroups={availableAbGroups}
                  availableDomainGroups={availableDomainGroups}
                  smtpStatus={smtpStatus}
                  knownEmails={knownEmails}
                  tokenStatus={tokenStatus}
                />
              )}
            </div>
          );
        })}
          </div>
        </>
      )}

      {activeTab === "temporary" && (
        <div className="log-alerts__rules-section">
          {editingOverrideId === "new" && (
            <div className="log-alerts__rule-card log-alerts__rule-card--new">
              <h3 className="log-alerts__rule-card-title">New Temporary Override</h3>
              <TemporaryOverrideForm
                draft={overrideDraft}
                onChange={setOverrideDraft}
                onSave={(draft) => void handleSaveOverride(draft)}
                onCancel={handleCancelOverrideForm}
                submitting={submitting}
                isNew={true}
                availableNodeIds={availableNodeIds}
                availableAbGroups={availableAbGroups}
                availableDomainGroups={availableDomainGroups}
                tokenStatus={tokenStatus}
                smtpStatus={smtpStatus}
                knownEmails={knownEmails}
              />
            </div>
          )}

          <div className="log-alerts__rules-header">
            <h2 className="log-alerts__rules-title">
              Temporary Overrides ({temporaryOverrides.length})
            </h2>
          </div>

          {loading && (
            <div className="log-alerts__loading">Loading overrides...</div>
          )}

          {!loading &&
            temporaryOverrides.length === 0 &&
            editingOverrideId !== "new" && (
              <div className="log-alerts__empty">
                <FontAwesomeIcon icon={faCircleInfo} />
                <p>No temporary overrides configured yet.</p>
              </div>
            )}

          {temporaryOverrides.map((override) => {
            const isExpanded = expandedIds.has(override.id);
            const isEditing = editingOverrideId === override.id;
            const isApplied = appliedScheduleIds.has(override.id);
            const overrideExpired = isExpired(override.expiresAt);
            const appliedNodes = appliedState
              .filter((e) => e.scheduleId === override.id)
              .map((e) => e.nodeId);
            const activeNodeScope = formatNodeScope(override.nodeIds);
            const showAppliedVia = shouldShowAppliedVia(
              override.nodeIds,
              appliedNodes,
            );

            return (
              <div
                key={override.id}
                className={`log-alerts__rule-card ${isApplied ? "dns-schedules__rule-card--active" : ""}`}
              >
                <div className="log-alerts__rule-card-header">
                  <div className="log-alerts__rule-card-info">
                    <span className="log-alerts__rule-name">{override.name}</span>
                    {isApplied && (
                      <span
                        className="dns-schedules__active-badge"
                        title={
                          showAppliedVia
                            ? `Active for: ${activeNodeScope}; applied via: ${appliedNodes.join(", ")}`
                            : `Active for: ${activeNodeScope}`
                        }
                      >
                        <FontAwesomeIcon icon={faBolt} /> Active
                      </span>
                    )}
                    {overrideExpired && (
                      <span className="dns-overrides__expired-badge">Expired</span>
                    )}
                    <span className="log-alerts__rule-meta">
                      {(override.advancedBlockingGroupNames ?? []).join(", ") || "—"}{" "}
                      &middot; {override.action === "block" ? "Block" : "Allow"}
                      {(override.domainGroupNames?.length ?? 0) > 0
                        ? ` · ${override.domainGroupNames.length} group${override.domainGroupNames.length === 1 ? "" : "s"}`
                        : ""}
                      {override.domainEntries.length > 0
                        ? ` · ${override.domainEntries.length} entr${override.domainEntries.length === 1 ? "y" : "ies"}`
                        : ""}
                      {(override.notifyEmails?.length ?? 0) > 0
                        ? ` · ${override.notifyEmails.length} email${override.notifyEmails.length === 1 ? "" : "s"}`
                        : ""}
                      {" · "}
                      {override.expiresAt
                        ? `expires ${formatLocalDateTime(override.expiresAt)}`
                        : "until turned off"}
                    </span>
                  </div>

                  <div className="log-alerts__rule-card-actions">
                    <button
                      type="button"
                      className={`log-alerts__toggle-btn log-alerts__toggle-btn--sm ${override.enabled && !overrideExpired ? "log-alerts__toggle-btn--on" : "log-alerts__toggle-btn--off"}`}
                      onClick={() => void handleToggleOverrideEnabled(override)}
                      disabled={togglingOverrideId === override.id || overrideExpired}
                      title={
                        override.enabled
                          ? "End override now"
                          : "Enable override"
                      }
                    >
                      <FontAwesomeIcon
                        icon={
                          togglingOverrideId === override.id
                            ? faRotate
                            : override.enabled && !overrideExpired
                              ? faToggleOn
                              : faToggleOff
                        }
                        className={
                          togglingOverrideId === override.id ? "fa-spin" : ""
                        }
                      />{" "}
                      <span className="dns-schedules__toggle-label">
                        {togglingOverrideId === override.id
                          ? ""
                          : override.enabled && !overrideExpired
                            ? "Active"
                            : "Ended"}
                      </span>
                    </button>

                    {override.enabled && !overrideExpired && (
                      <button
                        type="button"
                        className="btn btn--secondary btn--sm"
                        onClick={() =>
                          void handleToggleOverrideEnabled(override, false)
                        }
                        disabled={togglingOverrideId === override.id}
                      >
                        End Now
                      </button>
                    )}

                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => {
                        if (isEditing) {
                          handleCancelOverrideForm();
                        } else {
                          handleEditOverride(override);
                        }
                      }}
                    >
                      {isEditing ? "Cancel" : "Edit"}
                    </button>

                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => void handleCloneOverride(override)}
                      disabled={
                        cloningId === override.id ||
                        (override.enabled && !overrideExpired)
                      }
                      title={
                        override.enabled && !overrideExpired
                          ? "End the override before cloning it"
                          : "Clone override"
                      }
                    >
                      <FontAwesomeIcon
                        icon={cloningId === override.id ? faRotate : faCopy}
                        className={cloningId === override.id ? "fa-spin" : ""}
                      />
                    </button>

                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => void handleDeleteOverride(override)}
                      disabled={
                        deletingOverrideId === override.id ||
                        appliedScheduleIds.has(override.id)
                      }
                      title={
                        appliedScheduleIds.has(override.id)
                          ? "End the override before deleting it"
                          : "Delete override"
                      }
                    >
                      <FontAwesomeIcon
                        icon={
                          deletingOverrideId === override.id
                            ? faRotate
                            : faTrash
                        }
                        className={
                          deletingOverrideId === override.id ? "fa-spin" : ""
                        }
                      />
                    </button>

                    <button
                      type="button"
                      className="btn btn--ghost btn--sm"
                      onClick={() => {
                        setExpandedIds((prev) => {
                          const next = new Set(prev);
                          if (next.has(override.id)) {
                            next.delete(override.id);
                          } else {
                            next.add(override.id);
                          }
                          return next;
                        });
                      }}
                      title={isExpanded ? "Collapse" : "Expand"}
                    >
                      <FontAwesomeIcon
                        icon={isExpanded ? faChevronUp : faChevronDown}
                      />
                    </button>
                  </div>
                </div>

                {isExpanded && !isEditing && (
                  <div className="dns-schedules__rule-detail">
                    <div className="dns-schedules__detail-grid">
                      <div>
                        <strong>Group{override.advancedBlockingGroupNames.length > 1 ? "s" : ""}:</strong>{" "}
                        {override.advancedBlockingGroupNames.join(", ") || "—"}
                      </div>
                      <div>
                        <strong>Action:</strong>{" "}
                        {override.action === "block" ? "Block" : "Allow"}
                      </div>
                      <div>
                        <strong>Expires:</strong>{" "}
                        {override.expiresAt
                          ? formatLocalDateTime(override.expiresAt)
                          : "When turned off"}
                      </div>
                      <div>
                        <strong>Nodes:</strong> {activeNodeScope}
                      </div>
                      <div>
                        <strong>Cache flush:</strong>{" "}
                        {override.flushCacheOnChange ? "On change" : "Disabled"}
                      </div>
                      <div>
                        <strong>Email alerts:</strong>{" "}
                        {(override.notifyEmails?.length ?? 0) > 0
                          ? `${override.notifyEmails.join(", ")} (${Math.round((override.notifyDebounceSeconds ?? 300) / 60)} min debounce)`
                          : "Disabled"}
                      </div>
                    </div>
                    {override.notifyMessage && (
                      <div className="dns-schedules__entries-list">
                        <strong>Email message:</strong>{" "}
                        <span className="log-alerts__rule-meta">
                          {override.notifyMessage}
                          {override.notifyMessageOnly
                            ? " (custom message only)"
                            : ""}
                        </span>
                      </div>
                    )}
                    {(override.domainGroupNames?.length ?? 0) > 0 && (
                      <div className="dns-schedules__entries-list">
                        <strong>Domain Groups ({override.domainGroupNames.length}):</strong>
                        <ul>
                          {override.domainGroupNames.map((name) => (
                            <li key={name}>
                              <code>{name}</code>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    <div className="dns-schedules__entries-list">
                      <strong>Domain entries ({override.domainEntries.length}):</strong>
                      <ul>
                        {override.domainEntries.map((entry) => (
                          <li key={entry}>
                            <code>{entry}</code>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {isApplied && (
                      <div className="dns-schedules__applied-nodes">
                        <FontAwesomeIcon
                          icon={faBolt}
                          className="dns-schedules__applied-nodes-icon"
                        />
                        <div className="dns-schedules__applied-nodes-body">
                          <div>
                            <strong>Currently active for:</strong>{" "}
                            {activeNodeScope}
                          </div>
                          {showAppliedVia && (
                            <div className="dns-schedules__applied-via">
                              <strong>Applied via:</strong>{" "}
                              {appliedNodes.join(", ")}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {isEditing && (
                  <TemporaryOverrideForm
                    draft={overrideDraft}
                    onChange={setOverrideDraft}
                    onSave={(draft) => void handleSaveOverride(draft)}
                    onCancel={handleCancelOverrideForm}
                    submitting={submitting}
                    isNew={false}
                    availableNodeIds={availableNodeIds}
                    availableAbGroups={availableAbGroups}
                    availableDomainGroups={availableDomainGroups}
                    tokenStatus={tokenStatus}
                    smtpStatus={smtpStatus}
                    knownEmails={knownEmails}
                  />
                )}
              </div>
            );
          })}
        </div>
      )}

      <ConfirmModal
        isOpen={deleteConfirmSchedule !== null}
        title="Delete schedule"
        message={`Delete "${deleteConfirmSchedule?.name}"? DNS cleanup must finish before deletion.`}
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => void executeDeleteSchedule()}
        onCancel={() => setDeleteConfirmSchedule(null)}
      />

      <ConfirmModal
        isOpen={deleteConfirmOverride !== null}
        title="Delete temporary override"
        message={`Delete "${deleteConfirmOverride?.name}"? End the override and wait for DNS cleanup before deletion.`}
        confirmLabel="Delete"
        variant="danger"
        onConfirm={() => void executeDeleteOverride()}
        onCancel={() => setDeleteConfirmOverride(null)}
      />
    </section>
  );
}

export default AutomationPage;
