interface StatusBadgeProps {
  status: string;
  size?: "sm" | "default";
}

const STATUS_LABELS: Record<string, string> = {
  queued:    "Queued",
  scheduled: "Scheduled",
  claimed:   "Claimed",
  running:   "Running",
  completed: "Completed",
  failed:    "Failed",
  dead:      "Dead",
  cancelled: "Cancelled",
  idle:      "Idle",
  busy:      "Busy",
  offline:   "Offline",
  draining:  "Draining",
  healthy:   "Healthy",
  degraded:  "Degraded",
  critical:  "Critical",
};

export default function StatusBadge({ status, size = "default" }: StatusBadgeProps) {
  return (
    <span
      className={`badge ${status}`}
      style={size === "sm" ? { fontSize: 11, padding: "2px 8px" } : {}}
      role="status"
      aria-label={STATUS_LABELS[status] ?? status}
    >
      <span className="badge-dot" aria-hidden="true" />
      {STATUS_LABELS[status] ?? status}
    </span>
  );
}
