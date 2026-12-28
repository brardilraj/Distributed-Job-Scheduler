import { lazy } from "react";
import { BrowserRouter, Navigate, Route, Routes, useParams } from "react-router-dom";
import Shell from "./components/Shell";
import { ErrorNotice, Loading } from "./components/States";
import { LiveProvider } from "./lib/live";
import { SessionProvider, useSession } from "./lib/session";
import "./lib/theme";
import DeadLetters from "./pages/DeadLetters";
import DeadLetterDetail from "./pages/DeadLetterDetail";
import JobDetail from "./pages/JobDetail";
import Jobs from "./pages/Jobs";
import Login from "./pages/Login";
import Queues from "./pages/Queues";
import Schedules from "./pages/Schedules";
import Settings from "./pages/Settings";
import Workers from "./pages/Workers";

// The two pages with charts, so that the others do not wait for Chart.js.
const Overview = lazy(() => import("./pages/Overview"));
const Analytics = lazy(() => import("./pages/Analytics"));

/** Detail pages start fresh for each record instead of showing the previous one. */
const JobPage = () => <JobDetail key={useParams().jobId} />;
const DeadLetterPage = () => <DeadLetterDetail key={useParams().dlqId} />;

function Pages() {
  const { status, error, project, reload, signOut } = useSession();
  if (status === "loading") return <Loading what="your projects" />;
  if (status === "signed_out") return <Login />;
  if (status === "error" || !project) {
    return (
      <main className="standalone">
        <ErrorNotice error={error ?? new Error("You are not a member of any project yet.")} onRetry={() => void reload()} />
        <button className="button" onClick={signOut}>Sign out</button>
      </main>
    );
  }
  return (
    <LiveProvider key={project.id} projectId={project.id}>
      <Routes>
        <Route element={<Shell />}>
          <Route path="/overview" element={<Overview />} />
          <Route path="/queues" element={<Queues />} />
          <Route path="/jobs" element={<Jobs />} />
          <Route path="/jobs/:jobId" element={<JobPage />} />
          <Route path="/dlq" element={<DeadLetters />} />
          <Route path="/dlq/:dlqId" element={<DeadLetterPage />} />
          <Route path="/workers" element={<Workers />} />
          <Route path="/scheduled" element={<Schedules />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/overview" replace />} />
        </Route>
      </Routes>
    </LiveProvider>
  );
}

export default function App() {
  return (
    <SessionProvider>
      <BrowserRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <Pages />
      </BrowserRouter>
    </SessionProvider>
  );
}
