import { HydrationUnit } from "../base/hydration/unit";
import { useEffect, useState } from "react";
import { Field, Form } from "../forms";
import { useWorkspace } from "../useWorkspace";
import { returnPath } from "../app/return-path";
import { installationName } from "../identity";
import { Site } from "./Site";
import { RestoredOwner } from "./RestoredOwner";
import "./door.css";

// The workspace's own name-and-password door (/api/login, /api/setup and the restore mapping).
// Owners sign in by email at /signin; held password installations and restored owners come here.
export function LocalDoor() {
  const w = useWorkspace();
  const [restoring, setRestoring] = useState(false);
  useEffect(() => { setRestoring(new URLSearchParams(location.search).get('restore') === '1'); }, []);
  useEffect(() => {
    if (w.member) location.assign(returnPath(new URLSearchParams(location.search).get('returnTo')) ?? "/");
  }, [w.member]);
  return (
    <Site signIn={false} className="oc-door-page">
      <main id="main" className="oc-door">
        <HydrationUnit><section className="oc-door-copy" aria-labelledby="oc-door-title">
          <h1 id="oc-door-title">{restoring ? "Open your restored workspace" : w.setup ? "Create your response workspace" : "Sign in"}</h1>
          <p className="oc-door-line">
            {restoring ? "Your installation owner is signed in. Choose which administrator in the archive is you; this gives your owner account access to the restored team and data." : w.setup ? "Choose a name and a password for the first administrator." : "Use the name and password you use for this workspace."}
          </p>
          <p className="oc-door-links"><a href="/signin">Owner email sign-in</a></p>
          {!restoring && <div className="oc-door-card">
            <p className="oc-door-installation" data-installation-name>{installationName()}</p>
            <Form
              busy={w.busy || !w.ready}
              label={w.setup ? "Create workspace" : "Sign in"}
              onSubmit={(data) => w.run(w.setup ? "/api/setup" : "/api/login", data)}
            >
              <Field name="name" label="Name" />
              <Field name="password" label="Password" type="password" />
            </Form>
            {w.error && <p className="oc-door-error" role="alert">{w.error}</p>}
          </div>}
          <RestoredOwner onLinked={w.refresh} autoOpen={restoring} />
          {restoring && <button type="button" className="oc-door-reload" onClick={() => setRestoring(false)}>Use a workspace password instead</button>}
        </section></HydrationUnit>
      </main>
    </Site>
  );
}
