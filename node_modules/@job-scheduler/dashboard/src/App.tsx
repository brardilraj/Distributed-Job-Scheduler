import { BrowserRouter, Routes, Route, Navigate } from "react-router-dom";
import { AuthProvider, useAuth } from "./hooks/useAuth";
import { useWebSocket } from "./hooks/useWebSocket";
import { useState, useEffect, useCallback } from "react";
import Sidebar from "./components/Sidebar";
import Login from "./pages/Login";
import Overview from "./pages/Overview";
import Queues from "./pages/Queues";
import JobExplorer from "./pages/JobExplorer";
import JobDetail from "./pages/JobDetail";
import Workers from "./pages/Workers";
import DeadLetterQueue from "./pages/DeadLetterQueue";
import Scheduled from "./pages/Scheduled";
import Analytics from "./pages/Analytics";
import Settings from "./pages/Settings";
import "./styles/design-system.css";

const WS_URL = import.meta.env.VITE_WS_URL ?? "ws://localhost:3002";

function ProtectedLayout() {
  const { user, isLoading } = useAuth();
  const [dlqCount, setDlqCount] = useState(0);

  const onWSMessage = useCallback((msg: any) => {
    if (msg.type === "job:dead") {
      setDlqCount((c) => c + 1);
    }
  }, []);

  const { connected } = useWebSocket(WS_URL, onWSMessage);

  if (isLoading) {
    return (
      <div style={{ display: "flex", alignItems: "center", justifyContent: "center", height: "100vh" }}>
        <div className="spinner spinner-lg" />
      </div>
    );
  }

  if (!user) return <Navigate to="/login" replace />;

  return (
    <div className="app-layout">
      <Sidebar dlqCount={dlqCount} wsConnected={connected} />
      <main className="main-content">
        <Routes>
          <Route path="/overview" element={<Overview />} />
          <Route path="/queues" element={<Queues />} />
          <Route path="/jobs" element={<JobExplorer />} />
          <Route path="/jobs/:jobId" element={<JobDetail />} />
          <Route path="/workers" element={<Workers />} />
          <Route path="/dlq" element={<DeadLetterQueue />} />
          <Route path="/scheduled" element={<Scheduled />} />
          <Route path="/analytics" element={<Analytics />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="*" element={<Navigate to="/overview" replace />} />
        </Routes>
      </main>
    </div>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/login" element={<PublicRoute><Login /></PublicRoute>} />
          <Route path="/*" element={<ProtectedLayout />} />
        </Routes>
      </BrowserRouter>
    </AuthProvider>
  );
}

function PublicRoute({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useAuth();
  if (isLoading) return null;
  if (user) return <Navigate to="/overview" replace />;
  return <>{children}</>;
}
