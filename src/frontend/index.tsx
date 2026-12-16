import React, { useEffect, useState } from "react";
import ForgeReconciler, { Stack, Inline, Text, Textfield, Button, Lozenge, Label, Strong, SectionMessage } from "@forge/react";
import { invoke as rawInvoke } from "@forge/bridge";

// Newer bridge versions may wrap the resolver result in { body, metadata }.
async function invoke<T>(name: string, payload?: Record<string, unknown>): Promise<T> {
  const r: any = await rawInvoke(name, payload as any);
  return (r && typeof r === "object" && "body" in r && "metadata" in r ? r.body : r) as T;
}

type Check = { id: string; name: string; pass: boolean; severity: string; evidence: string };
type Run = { verdict: string; target: string; startedAt: string; proofHash: string; checks: Check[]; paletteFindings: string[] };

const App = () => {
  const [url, setUrl] = useState("https://example.com/");
  const [busy, setBusy] = useState(false);
  const [run, setRun] = useState<Run | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => { invoke<Run | null>("lastRun").then((r) => r && setRun(r)).catch(() => undefined); }, []);
  const go = async () => {
    setBusy(true); setErr("");
    try {
      const r = await invoke<{ report?: Run; error?: string; logged?: boolean }>("runGate", { url });
      if (r?.error) setErr(r.error);
      else if (r?.report) {
        // Drop the previous run first so its result lines unmount before the new run renders.
        // Forge's UI Kit reconciler can otherwise leave a line from the previous run on screen
        // (for example a refused SG-URL-001 line above the next run's results).
        const next = r.report;
        setRun(null);
        await new Promise((done) => setTimeout(done, 0));
        setRun(next);
      }
      if (r && r.logged === false) setErr("Checks ran but logging to the issue failed.");
    } catch { setErr("Gate run failed. Try again."); }
    setBusy(false);
  };
  return (
    <Stack space="space.100">
      <Label labelFor="sg-url">Target URL (https, allowlisted hosts)</Label>
      <Textfield id="sg-url" name="url" value={url} onChange={(e) => setUrl(e.target.value)} />
      <Button appearance="primary" onClick={go} isDisabled={busy}>{busy ? "Running checks" : "Run Ship Gate"}</Button>
      {err ? <SectionMessage appearance="error"><Text>{err}</Text></SectionMessage> : null}
      {run ? (
        <Stack space="space.050" key={run.startedAt + ":" + run.proofHash}>
          <Inline space="space.100"><Strong>Verdict</Strong><Lozenge appearance={run.verdict === "SHIP" ? "success" : "removed"}>{run.verdict}</Lozenge></Inline>
          <Text>{run.target} at {run.startedAt}</Text>
          {run.checks.map((c, i) => (<Text key={run.proofHash + ":" + i}>{(c.pass ? "PASS " : "FAIL ") + c.id + " " + c.name + ": " + c.evidence}</Text>))}
          {run.paletteFindings.map((f, i) => (<Text key={"p" + i}>{f}</Text>))}
          <Text>Proof {run.proofHash}</Text>
        </Stack>
      ) : <Text>No gate run on this issue yet.</Text>}
    </Stack>
  );
};
ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
