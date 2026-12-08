import { useState, useEffect, useMemo } from "react";
import { apiFetch } from "./api.js";
import ApplicationForm from "./components/ApplicationForm.jsx";
import ApplicationCard from "./components/ApplicationCard.jsx";
import LoadingState from "./components/LoadingState.jsx";
import EmptyState from "./components/EmptyState.jsx";
import ErrorMessage from "./components/ErrorMessage.jsx";

const TOKEN_STORAGE_KEY = "jobhunt_token";
// "user" | "demo" | "guest". Stored next to the token so a reload keeps
// the banner and the read-only guest view instead of quietly turning a
// guest session into what looks like a normal empty account.
const MODE_STORAGE_KEY = "jobhunt_mode";

export default function App() {
  const [token, setToken] = useState(() => localStorage.getItem(TOKEN_STORAGE_KEY));
  const [mode, setMode] = useState(() => localStorage.getItem(MODE_STORAGE_KEY) || "user");
  const [userEmail, setUserEmail] = useState(null);

  function handleAuthSuccess(newToken, email, nextMode = "user") {
    localStorage.setItem(TOKEN_STORAGE_KEY, newToken);
    localStorage.setItem(MODE_STORAGE_KEY, nextMode);
    setToken(newToken);
    setUserEmail(email);
    setMode(nextMode);
  }

  function handleLogout() {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
    localStorage.removeItem(MODE_STORAGE_KEY);
    setToken(null);
    setUserEmail(null);
    setMode("user");
  }

  // Leaving the demo deletes the throwaway account on the server (best
  // effort) and then drops the session locally either way, so a failed
  // cleanup can never trap a visitor inside the demo.
  async function handleExitDemo() {
    if (token) await apiFetch("/auth/demo", { method: "DELETE", token });
    handleLogout();
  }

  if (!token) {
    return <AuthScreen onAuthSuccess={handleAuthSuccess} />;
  }

  return (
    <ApplicationsScreen
      token={token}
      mode={mode}
      userEmail={userEmail}
      onLogout={handleLogout}
      onExitDemo={handleExitDemo}
    />
  );
}

function AuthScreen({ onAuthSuccess }) {
  const [mode, setMode] = useState("login"); // "login" | "signup"
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [errors, setErrors] = useState([]);
  const [submitting, setSubmitting] = useState(false);

  async function handleSubmit(event) {
    event.preventDefault();
    setSubmitting(true);
    setErrors([]);
    const path = mode === "login" ? "/auth/login" : "/auth/signup";
    const { ok, data } = await apiFetch(path, { method: "POST", body: { email, password } });
    setSubmitting(false);
    if (!ok) {
      setErrors(data.messages || [data.message || "Something went wrong."]);
      return;
    }
    onAuthSuccess(data.token, data.user.email, "user");
  }

  // Both entry points hand back a token exactly like login does; the only
  // difference is the mode the app remembers alongside it.
  async function startSession(path, nextMode) {
    setSubmitting(true);
    setErrors([]);
    const { ok, status, data } = await apiFetch(path, { method: "POST" });
    setSubmitting(false);
    if (!ok) {
      setErrors(data.messages || [data.message || `Server responded ${status}`]);
      return;
    }
    onAuthSuccess(data.token, data.user?.email ?? null, nextMode);
  }

  return (
    <div className="auth-shell">
      <h1 style={{ marginBottom: "1.5rem" }}>Job Hunt Command Center</h1>
      <div className="auth-tabs">
        <button type="button" className="btn btn-secondary" onClick={() => setMode("login")} disabled={mode === "login"}>
          Log in
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setMode("signup")} disabled={mode === "signup"}>
          Sign up
        </button>
      </div>
      <form onSubmit={handleSubmit} className="card card-padded" aria-label={mode === "login" ? "Log in" : "Sign up"}>
        <div className="field">
          <label htmlFor="auth-email">Email</label>
          <input id="auth-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        </div>
        <div className="field">
          <label htmlFor="auth-password">Password</label>
          <input
            id="auth-password"
            type="password"
            placeholder={mode === "signup" ? "Min 8 characters" : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        </div>
        <div className="form-actions">
          <button type="submit" className="btn btn-primary" disabled={submitting}>
            {submitting ? "..." : mode === "login" ? "Log in" : "Sign up"}
          </button>
        </div>
        {errors.length > 0 && (
          <ul className="error-list" role="alert">
            {errors.map((e) => (
              <li key={e}>{e}</li>
            ))}
          </ul>
        )}
      </form>

      <div className="auth-alt">
        <div className="auth-alt-label">or look around first</div>
        <button type="button" className="btn btn-secondary" onClick={() => startSession("/auth/demo", "demo")} disabled={submitting}>
          Try the demo
        </button>
        <p className="auth-alt-note">
          A sample workspace with six fictional applications. Nothing you do there touches a real account.
        </p>
        <button type="button" className="btn btn-secondary" onClick={() => startSession("/auth/guest", "guest")} disabled={submitting}>
          Continue as guest
        </button>
        <p className="auth-alt-note">Read only. Sign up when you want to add your own applications.</p>
      </div>
    </div>
  );
}

function ModeBanner({ mode, onExitDemo }) {
  if (mode === "demo") {
    return (
      <div className="mode-banner mode-banner-demo" role="status">
        <div>
          <strong>Demo data</strong>
          <p>
            Sample applications for a made-up job hunt. Edits here are yours alone and disappear when you exit the demo.
          </p>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onExitDemo}>
          Exit demo
        </button>
      </div>
    );
  }

  if (mode === "guest") {
    return (
      <div className="mode-banner mode-banner-guest" role="status">
        <div>
          <strong>Guest mode — read only</strong>
          <p>You are browsing a sample workspace. Sign up to track your own applications and use the AI tools.</p>
        </div>
      </div>
    );
  }

  return null;
}

function ApplicationsScreen({ token, mode, userEmail, onLogout, onExitDemo }) {
  const [applications, setApplications] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);

  const [editingApplication, setEditingApplication] = useState(null);
  const [formSubmitting, setFormSubmitting] = useState(false);
  const [formErrors, setFormErrors] = useState([]);
  const [addFormResetCount, setAddFormResetCount] = useState(0);

  const [deletingId, setDeletingId] = useState(null);
  const [actionError, setActionError] = useState(null);

  const readOnly = mode === "guest";

  async function loadApplications() {
    setLoading(true);
    setLoadError(null);
    const { ok, status, data } = await apiFetch("/applications", { token });
    if (!ok) {
      if (status === 401) return onLogout(); // token expired/invalid — back to login
      setLoadError(data.message || `Server responded ${status}`);
    } else {
      setApplications(data);
    }
    setLoading(false);
  }

  useEffect(() => {
    loadApplications();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleFormSubmit(values) {
    setFormSubmitting(true);
    setFormErrors([]);
    setActionError(null);

    if (editingApplication) {
      const { ok, status, data } = await apiFetch(`/applications/${editingApplication.id}`, { method: "PATCH", body: values, token });
      setFormSubmitting(false);
      if (!ok) {
        if (status === 401) return onLogout();
        setFormErrors(data.messages || [data.message || "Something went wrong."]);
        return; // stay in edit mode; the form's own state (what the user typed) is untouched
      }
      setApplications((prev) => prev.map((a) => (a.id === data.id ? data : a)));
      setEditingApplication(null);
    } else {
      const { ok, status, data } = await apiFetch("/applications", { method: "POST", body: values, token });
      setFormSubmitting(false);
      if (!ok) {
        if (status === 401) return onLogout();
        setFormErrors(data.messages || [data.message || "Something went wrong."]);
        return; // preserve entered values — form is not remounted on failure
      }
      setApplications((prev) => [data, ...prev]);
      setAddFormResetCount((n) => n + 1); // forces a fresh, empty form after a successful add
    }
  }

  function handleEditClick(application) {
    setFormErrors([]);
    setActionError(null);
    setEditingApplication(application);
  }

  function handleCancelEdit() {
    setFormErrors([]);
    setEditingApplication(null);
  }

  async function handleDelete(application) {
    if (deletingId) return; // a delete is already in flight; ignore duplicate clicks
    const confirmed = window.confirm(`Delete the application for ${application.role} at ${application.company}? This cannot be undone.`);
    if (!confirmed) return;

    setDeletingId(application.id);
    setActionError(null);
    const { ok, status, data } = await apiFetch(`/applications/${application.id}`, { method: "DELETE", token });
    setDeletingId(null);

    if (!ok) {
      if (status === 401) return onLogout();
      setActionError(data.message || "Could not delete the application.");
      return; // application stays visible — deletion did not happen
    }
    setApplications((prev) => prev.filter((a) => a.id !== application.id));
  }

  // A stable-until-it-should-change key: switching which application
  // is being edited (or leaving edit mode) changes this, which is
  // exactly when ApplicationForm should remount and reset. A failed
  // save changes neither editingApplication.id nor addFormResetCount,
  // so the key — and therefore the form's in-progress state — stays
  // untouched.
  const formKey = editingApplication ? `edit-${editingApplication.id}` : `add-${addFormResetCount}`;
  const formInitialValues = useMemo(() => {
    if (!editingApplication) return undefined;
    const { company, role, jobUrl, jobDescription, status } = editingApplication;
    return { company, role, jobUrl: jobUrl ?? "", jobDescription, status };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingApplication?.id]);

  return (
    <div className="page">
      <div className="page-header">
        <h1>Job Hunt Command Center</h1>
        <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
          {mode === "demo" && <span className="user-email">Demo visitor</span>}
          {mode === "guest" && <span className="user-email">Guest</span>}
          {mode === "user" && userEmail && <span className="user-email">{userEmail}</span>}
          {/* In demo mode the banner's own "Exit demo" is the way out, so
              there is one clear control instead of two. */}
          {mode !== "demo" && (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onLogout}>
              {mode === "guest" ? "Leave" : "Log out"}
            </button>
          )}
        </div>
      </div>

      <ModeBanner mode={mode} onExitDemo={onExitDemo} />

      {readOnly ? (
        <div className="card card-padded guest-cta">
          <p>
            <strong>This is a read-only guest view.</strong> Create a free account to add your own applications, tailor a
            resume to a job post and generate a PDF report.
          </p>
          <button type="button" className="btn btn-primary" onClick={onLogout}>
            Create a free account
          </button>
        </div>
      ) : (
        <ApplicationForm
          key={formKey}
          mode={editingApplication ? "edit" : "add"}
          initialValues={formInitialValues}
          onSubmit={handleFormSubmit}
          onCancel={handleCancelEdit}
          submitting={formSubmitting}
          errors={formErrors}
        />
      )}

      <h2 className="section-title">Applications</h2>

      <ErrorMessage message={actionError} />

      {loading && <LoadingState label="Loading applications..." />}
      {loadError && <ErrorMessage message={`Could not load applications: ${loadError}`} />}
      {!loading && !loadError && applications.length === 0 && (
        <EmptyState message="No applications yet. Add your first application above." />
      )}

      {!loading && !loadError && applications.length > 0 && (
        <ul className="applications-list">
          {applications.map((application) => (
            <ApplicationCard
              key={application.id}
              application={application}
              token={token}
              readOnly={readOnly}
              onUnauthorized={onLogout}
              onEdit={handleEditClick}
              onDelete={handleDelete}
              deleting={deletingId === application.id}
            />
          ))}
        </ul>
      )}
    </div>
  );
}
