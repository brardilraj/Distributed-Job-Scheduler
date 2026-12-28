import { useState, type FormEvent } from "react";
import { Field } from "../components/Dialog";
import { ErrorNotice } from "../components/States";
import { useAction, usePageTitle } from "../lib/hooks";
import { useSession } from "../lib/session";

/** Created by `npm run setup`. */
const DEMO = { email: "demo@jobflow.dev", password: "Jf#Demo2024!" };

export default function Login() {
  const { signIn } = useSession();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [form, setForm] = useState({ email: "", password: "", name: "" });
  const { run, busy, error } = useAction();
  const registering = mode === "register";
  usePageTitle(registering ? "Create an account" : "Sign in");
  const bind = (key: keyof typeof form) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: e.target.value })),
  });
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const { name, ...login } = form;
    void run(() => signIn(`/api/auth/${mode}`, registering ? { ...login, name } : login));
  };

  return (
    <main className="login">
      <p className="brand"><img src="/favicon.svg" alt="" width={28} height={28} /> JobFlow</p>
      <h1>{registering ? "Create an account" : "Sign in"}</h1>
      <ErrorNotice error={error} />
      <form onSubmit={submit} className="fields">
        {registering && <Field label="Name"><input {...bind("name")} required minLength={2} autoComplete="name" /></Field>}
        <Field label="Email"><input {...bind("email")} type="email" required autoComplete="email" /></Field>
        <Field label="Password" hint={registering ? "At least 8 characters." : undefined}>
          <input {...bind("password")} type="password" required minLength={registering ? 8 : undefined} autoComplete={registering ? "new-password" : "current-password"} />
        </Field>
        <button className="button is-primary" disabled={busy}>{busy ? "One moment…" : registering ? "Create the account" : "Sign in"}</button>
      </form>
      <div className="login-alternatives">
        <button className="text-button" onClick={() => setMode(registering ? "login" : "register")}>
          {registering ? "I already have an account" : "Create an account"}
        </button>
        {!registering && (
          <button className="text-button" disabled={busy} onClick={() => void run(() => signIn("/api/auth/login", DEMO))}>Use the demo account</button>
        )}
      </div>
    </main>
  );
}
