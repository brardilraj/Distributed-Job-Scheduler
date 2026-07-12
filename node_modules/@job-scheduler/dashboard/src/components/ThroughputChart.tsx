import { Line } from "react-chartjs-2";
import {
  Chart as ChartJS,
  CategoryScale, LinearScale, PointElement, LineElement,
  Title, Tooltip, Legend, Filler
} from "chart.js";

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Title, Tooltip, Legend, Filler);

interface ThroughputChartProps {
  data: Array<{ hour: string; completed: number; failed: number }>;
  title?: string;
}

export default function ThroughputChart({ data, title = "Job Throughput" }: ThroughputChartProps) {
  const labels = data.map((d) => {
    const date = new Date(d.hour);
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  });

  const chartData = {
    labels,
    datasets: [
      {
        label: "Completed",
        data: data.map((d) => Number(d.completed)),
        borderColor: "#059669",
        backgroundColor: "rgba(5, 150, 105, 0.08)",
        fill: true,
        tension: 0.4,
        pointRadius: 3,
        pointHoverRadius: 5,
        borderWidth: 2,
      },
      {
        label: "Failed",
        data: data.map((d) => Number(d.failed)),
        borderColor: "#DC2626",
        backgroundColor: "rgba(220, 38, 38, 0.06)",
        fill: true,
        tension: 0.4,
        pointRadius: 3,
        pointHoverRadius: 5,
        borderWidth: 2,
      },
    ],
  };

  const options = {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: "index" as const, intersect: false },
    plugins: {
      legend: {
        labels: {
          color: "#64748B",
          font: { family: "'Plus Jakarta Sans', sans-serif", size: 12, weight: "600" as any },
          boxWidth: 10,
          boxHeight: 2,
          padding: 16,
        },
      },
      tooltip: {
        backgroundColor: "#0F172A",
        borderColor: "rgba(255,255,255,0.08)",
        borderWidth: 1,
        titleColor: "#F1F5F9",
        bodyColor: "#94A3B8",
        padding: 12,
        cornerRadius: 10,
        titleFont: { family: "'Plus Jakarta Sans', sans-serif", size: 13, weight: "700" as any },
        bodyFont: { family: "'Plus Jakarta Sans', sans-serif", size: 12 },
      },
    },
    scales: {
      x: {
        grid: { color: "#F1F5F9", drawBorder: false },
        ticks: { color: "#94A3B8", font: { size: 11, family: "'Plus Jakarta Sans', sans-serif" } },
        border: { display: false },
      },
      y: {
        grid: { color: "#F1F5F9", drawBorder: false },
        ticks: { color: "#94A3B8", font: { size: 11, family: "'Plus Jakarta Sans', sans-serif" } },
        border: { display: false },
        beginAtZero: true,
      },
    },
  };

  const containerStyle: React.CSSProperties = {
    background: "var(--bg-card)",
    border: "1px solid var(--border-subtle)",
    borderRadius: "var(--radius-lg)",
    padding: "var(--space-6)",
    boxShadow: "var(--shadow-sm)",
  };

  const IcoChart = () => (
    <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 13l4-4 3 3 4-5 3 3" /><path d="M2 16h14" />
    </svg>
  );

  if (data.length === 0) {
    return (
      <div style={containerStyle}>
        <div style={{ fontSize: "var(--text-base)", fontWeight: 700, marginBottom: "var(--space-5)", color: "var(--text-primary)", letterSpacing: "-0.01em" }}>{title}</div>
        <div className="empty-state" style={{ padding: "var(--space-12)" }}>
          <div className="empty-state-icon"><IcoChart /></div>
          <div className="empty-title">No throughput data yet</div>
          <div className="empty-desc">Data will appear once jobs start processing</div>
        </div>
      </div>
    );
  }

  return (
    <div style={containerStyle}>
      <div style={{ fontSize: "var(--text-base)", fontWeight: 700, marginBottom: "var(--space-5)", color: "var(--text-primary)", letterSpacing: "-0.01em" }}>{title}</div>
      <div style={{ height: "240px" }}>
        <Line data={chartData} options={options} />
      </div>
    </div>
  );
}
