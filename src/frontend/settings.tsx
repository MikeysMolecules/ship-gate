import React, { useEffect, useState } from "react";
import ForgeReconciler, { Stack, Inline, Text, Textfield, TextArea, Button, Label, Checkbox, SectionMessage, Heading } from "@forge/react";
import { invoke as rawInvoke } from "@forge/bridge";

async function invoke<T>(name: string, payload?: Record<string, unknown>): Promise<T> {
  const r: any = await rawInvoke(name, payload as any);
  return (r && typeof r === "object" && "body" in r && "metadata" in r ? r.body : r) as T;
}

type Form = { targets: string; privatePaths: string; hourlyRunCap: string; existing: boolean; deploy: boolean; tokenPreset: "demo" | "custom"; tokens: string; freshnessHours: string; attest: boolean; rollbackTarget: string };
const EMPTY: Form = { targets: "", privatePaths: "", hourlyRunCap: "20", existing: true, deploy: true, tokenPreset: "demo", tokens: "", freshnessHours: "4", attest: false, rollbackTarget: "" };
const lines = (s: string) => s.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);

function fromConfig(c: any, rb: any): Form {
  if (!c) return EMPTY;
  return {
    targets: (c.targets ?? []).join("\n"), privatePaths: (c.privatePaths ?? []).join("\n"), hourlyRunCap: String(c.hourlyRunCap ?? 20),
    existing: c.gates?.existing !== false, deploy: c.gates?.deploy !== false, tokenPreset: c.tokenPreset === "custom" ? "custom" : "demo",
    tokens: (c.tokens ?? []).join(", "), freshnessHours: String(c.freshnessHours ?? 4), attest: c.ownerAttestation?.attested === true, rollbackTarget: rb?.target ?? "",
  };
}

const App = () => {
  const [form, setForm] = useState<Form>(EMPTY);
  const [demo, setDemo] = useState<any>(null);
  const [project, setProject] = useState("");
  const [saved, setSaved] = useState<any>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [msg, setMsg] = useState("");
  const set = (k: keyof Form, v: any) => setForm((f) => ({ ...f, [k]: v }));

  useEffect(() => {
    invoke<any>("getSettings").then((r) => {
      if (r?.error) { setErrors([r.error]); return; }
      setProject(r.project); setDemo(r.demo); setSaved(r.config);
      setForm(fromConfig(r.config, r.rollback));
    }).catch(() => setErrors(["Could not load settings."]));
  }, []);

  const loadDemo = () => {
    if (!demo) return;
    setForm({ ...fromConfig(demo, { target: demo.rollbackTarget }), attest: false });
    setMsg("Demo config loaded. Review it, tick the ownership box, then save.");
  };

  const save = async () => {
    setErrors([]); setMsg("");
    try {
      const r = await invoke<any>("saveSettings", {
        targets: lines(form.targets), privatePaths: lines(form.privatePaths), hourlyRunCap: form.hourlyRunCap,
        gates: { existing: form.existing, deploy: form.deploy }, tokenPreset: form.tokenPreset, tokens: lines(form.tokens),
        freshnessHours: form.freshnessHours, attest: form.attest, rollbackTarget: form.rollbackTarget,
      });
      if (!r?.ok) { setErrors(r?.errors ?? ["Save failed."]); return; }
      setSaved(r.config); setForm(fromConfig(r.config, r.rollback)); setMsg("Settings saved.");
    } catch { setErrors(["Save failed."]); }
  };

  return (
    <Stack space="space.150">
      <Heading size="medium">Ship Gate settings{project ? " for " + project : ""}</Heading>
      <Inline space="space.100"><Button onClick={loadDemo}>Load demo config</Button></Inline>
      <Label labelFor="sg-targets">Target URLs (https, allowlisted hosts, one per line)</Label>
      <TextArea id="sg-targets" name="targets" value={form.targets} onChange={(e: any) => set("targets", e.target.value)} />
      <Label labelFor="sg-private">Private paths (one per line, each must return 401 or 403)</Label>
      <TextArea id="sg-private" name="privatePaths" value={form.privatePaths} onChange={(e: any) => set("privatePaths", e.target.value)} />
      <Label labelFor="sg-cap">Hourly run cap</Label>
      <Textfield id="sg-cap" name="hourlyRunCap" value={form.hourlyRunCap} onChange={(e: any) => set("hourlyRunCap", e.target.value)} />
      <Checkbox label="Run the existing gates (HTTP, HTML, security headers, palette, legal compliance)" isChecked={form.existing} onChange={(e: any) => set("existing", e.target.checked)} />
      <Checkbox label="Run Gate 3, the deploy and rollback check" isChecked={form.deploy} onChange={(e: any) => set("deploy", e.target.checked)} />
      <Checkbox label="Use custom design tokens instead of the demo preset" isChecked={form.tokenPreset === "custom"} onChange={(e: any) => set("tokenPreset", e.target.checked ? "custom" : "demo")} />
      {form.tokenPreset === "custom" ? (<>
        <Label labelFor="sg-tokens">Token colors (hex, separated by commas)</Label>
        <Textfield id="sg-tokens" name="tokens" value={form.tokens} onChange={(e: any) => set("tokens", e.target.value)} />
      </>) : null}
      <Label labelFor="sg-fresh">Freshness hours</Label>
      <Textfield id="sg-fresh" name="freshnessHours" value={form.freshnessHours} onChange={(e: any) => set("freshnessHours", e.target.value)} />
      <Label labelFor="sg-rollback">Rollback target (recorded when you save)</Label>
      <Textfield id="sg-rollback" name="rollbackTarget" value={form.rollbackTarget} onChange={(e: any) => set("rollbackTarget", e.target.value)} />
      <Checkbox label="I own or may test this target" isChecked={form.attest} onChange={(e: any) => set("attest", e.target.checked)} />
      {saved?.ownerAttestation?.attested ? <Text>Attested by {saved.ownerAttestation.userId} at {saved.ownerAttestation.at}</Text> : <Text>Not attested. Ship Gate will not probe until this box is ticked and saved.</Text>}
      <Inline space="space.100"><Button appearance="primary" onClick={save}>Save</Button></Inline>
      {msg ? <SectionMessage appearance="information"><Text>{msg}</Text></SectionMessage> : null}
      {errors.length ? <SectionMessage appearance="error"><Stack space="space.050">{errors.map((e, i) => <Text key={i}>{e}</Text>)}</Stack></SectionMessage> : null}
    </Stack>
  );
};
ForgeReconciler.render(<React.StrictMode><App /></React.StrictMode>);
