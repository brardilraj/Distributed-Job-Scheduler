interface MetricCardProps {
  label: string;
  value: string | number;
  icon: React.ReactNode;
  variant?: "brand" | "success" | "warning" | "danger" | "info" | "purple";
  subtitle?: string;
  change?: { value: string; direction: "up" | "down" | "neutral" };
}

export default function MetricCard({
  label, value, icon, variant = "brand", subtitle, change,
}: MetricCardProps) {
  return (
    <div className={`metric-card ${variant}`} role="article" aria-label={`${label}: ${value}`}>
      <div className="metric-header">
        <span className="metric-label">{label}</span>
        <div className="metric-icon-wrap" aria-hidden="true">
          <div className="metric-icon-bg" />
          <div className="metric-icon-content">{icon}</div>
        </div>
      </div>
      <div className="metric-value">{typeof value === "number" ? value.toLocaleString() : value}</div>
      {subtitle && <div className="metric-subtitle">{subtitle}</div>}
      {change && (
        <div
          style={{
            marginTop: "var(--space-2)",
            fontSize: "var(--text-xs)",
            fontWeight: 600,
            color: change.direction === "up" ? "var(--success)" : change.direction === "down" ? "var(--danger)" : "var(--text-muted)",
            display: "flex",
            alignItems: "center",
            gap: "3px",
          }}
        >
          <span>{change.direction === "up" ? "↑" : change.direction === "down" ? "↓" : "→"}</span>
          <span>{change.value}</span>
        </div>
      )}
    </div>
  );
}
