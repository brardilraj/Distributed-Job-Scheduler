import { useMemo } from "react";
import { BarElement, CategoryScale, Chart, LinearScale, Tooltip, type ChartOptions } from "chart.js";
import { Bar } from "react-chartjs-2";
import type { Jsonify, ThroughputPoint } from "@job-scheduler/shared";
import { count } from "../lib/format";
import { useTheme } from "../lib/theme";

Chart.register(BarElement, CategoryScale, LinearScale, Tooltip);

/** Longer windows are shown per day. Hundreds of hourly bars cannot be read. */
const HOURLY_UP_TO = 72;

function group(points: Jsonify<ThroughputPoint>[]) {
  if (points.length <= HOURLY_UP_TO) {
    return points.map((p) => ({ ...p, label: new Date(p.hour).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) }));
  }
  const days = new Map<string, { label: string; completed: number; failed: number }>();
  for (const p of points) {
    const label = new Date(p.hour).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
    const day = days.get(label) ?? { label, completed: 0, failed: 0 };
    day.completed += p.completed;
    day.failed += p.failed;
    days.set(label, day);
  }
  return [...days.values()];
}

/** Finished jobs over time. Failures carry the colour, successes stay grey. */
export function ThroughputChart({ points }: { points: Jsonify<ThroughputPoint>[] }) {
  const { theme } = useTheme();
  const rows = useMemo(() => group(points), [points]);
  const unit = points.length <= HOURLY_UP_TO ? "hour" : "day";

  const { data, options } = useMemo(() => {
    // Chart.js draws on a canvas, so the tokens have to be read. `theme` is a dependency for that.
    const style = getComputedStyle(document.documentElement);
    const token = (name: string) => style.getPropertyValue(name).trim();
    const font = { family: token("--sans"), size: 12 };
    const bars = { maxBarThickness: 24, borderColor: token("--bg"), borderSkipped: false as const, borderWidth: { top: 1, bottom: 1 }, borderRadius: 2 };
    const chartOptions: ChartOptions<"bar"> = {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: "index", intersect: false },
      scales: {
        x: { stacked: true, grid: { display: false }, border: { color: token("--line-strong") }, ticks: { font, color: token("--ink-3"), maxRotation: 0, autoSkipPadding: 24 } },
        y: { stacked: true, beginAtZero: true, border: { display: false }, grid: { color: token("--line") }, ticks: { font, color: token("--ink-3"), precision: 0, maxTicksLimit: 5 } },
      },
      plugins: {
        tooltip: {
          backgroundColor: token("--ink"), titleColor: token("--bg"), bodyColor: token("--bg"), titleFont: font, bodyFont: font,
          cornerRadius: 3, padding: 8, boxWidth: 8, boxHeight: 8,
        },
      },
    };
    return {
      data: {
        labels: rows.map((r) => r.label),
        datasets: [
          { label: "Failed", data: rows.map((r) => r.failed), backgroundColor: token("--chart-bad"), ...bars },
          { label: "Completed", data: rows.map((r) => r.completed), backgroundColor: token("--chart-ok"), ...bars },
        ],
      },
      options: chartOptions,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows, theme]);

  return (
    <figure className="chart">
      <ul className="legend">
        <li><i className="is-completed" /> Completed</li>
        <li><i className="is-failed" /> Failed</li>
        <li className="muted">per {unit}</li>
      </ul>
      <div className="chart-canvas" aria-hidden="true"><Bar data={data} options={options} /></div>
      <details className="more">
        <summary>Show as a table</summary>
        <div className="scroll" tabIndex={0} role="region" aria-label={`Finished jobs per ${unit}`}>
          <table className="plain-table">
            <thead><tr><th scope="col">{unit === "hour" ? "Hour" : "Day"}</th><th scope="col" className="num">Completed</th><th scope="col" className="num">Failed</th></tr></thead>
            <tbody>
              {rows.map((r, i) => (
                <tr key={i}><th scope="row">{r.label}</th><td className="num">{count(r.completed)}</td><td className="num">{count(r.failed)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </figure>
  );
}
