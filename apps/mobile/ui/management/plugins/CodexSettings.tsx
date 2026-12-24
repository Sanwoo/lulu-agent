import { useEffect, useRef, useState } from "react";
import { Linking, StyleSheet, Text, View } from "react-native";
import type { CodexPluginCommand, CodexPluginState } from "../../../shared/plugin-public/codex";
import { presentFailure, type FailurePresentation } from "../../client";
import { Action, FeedbackLine, Field, Section } from "../controls";
import type { PluginSettingsProps } from "./types";
import { createTranslator } from "../../../shared/i18n/messages";

export function CodexSettings({ token, translate, plugin, output, client, run, busy, advanced }: PluginSettingsProps) {
  const state = plugin.state as unknown as CodexPluginState;
  const auth = plugin.auth;
  const authorizing = auth?.state === "authorizing";
  const signedIn = auth?.state === "signed_in";
  const savedEnv = state.environment ?? plugin.configuration.environment ?? "";
  const savedBranch = state.branch ?? plugin.configuration.branch ?? "";
  const [environment, setEnvironment] = useState(savedEnv);
  const [branch, setBranch] = useState(savedBranch);
  const [details, setDetails] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [failure, setFailure] = useState<FailurePresentation>();
  const [update, setUpdate] = useState<CodexPluginCommand["type"]>();
  const requestedEnvironments = useRef(false);
  const t = createTranslator(translate);
  const color = token("foreground");
  const muted = token("muted-foreground");
  const failureLabels = { show: t("showDiagnostics"), hide: t("hideDiagnostics") };
  const accountStatus = !plugin.enabled ? "pluginDisabled" : authorizing ? "pluginAuthorizing" : signedIn ? "pluginSignedIn"
    : auth?.state === "unavailable" ? "pluginAccountUnavailable" : "pluginSignedOut";
  const command = (command: CodexPluginCommand) => run({ type: "command", command });
  const catalogs = state.cloudEnvironments ?? [];
  const named = catalogs.filter(item => item.name === environment);
  const selected = catalogs.find(item => item.id === environment) ?? (named.length === 1 ? named[0] : undefined);

  useEffect(() => { setEnvironment(savedEnv); setBranch(savedBranch); }, [savedEnv, savedBranch]);
  useEffect(() => { if (plugin.enabled) void run({ type: "refresh" }); }, [plugin.enabled, run]);
  useEffect(() => {
    if (!plugin.enabled || !signedIn) { requestedEnvironments.current = false; return; }
    if (!busy && !requestedEnvironments.current) {
      requestedEnvironments.current = true;
      void run({ type: "command", command: { type: "load_cloud_environments" } satisfies CodexPluginCommand });
    }
  }, [busy, plugin.enabled, run, signedIn]);

  function openSignIn() {
    if (!auth?.url) return;
    setFailure(undefined);
    void Linking.openURL(auth.url).catch(error => setFailure(presentFailure(error, translate)));
  }

  const receipt = output?.receipt ?? plugin.lastExecution;
  const receiptFailure = receipt?.failure ? presentFailure(receipt.failure, translate) : undefined;
  return <View style={styles.sections}>
    <Section token={token} title={t("pluginAccountSection")}>
      <Text style={{ color }}>{`${t("pluginChatGptAccount")} · ${t(accountStatus)}${auth?.accountLabel ? ` · ${auth.accountLabel}` : ""}`}</Text>
      {authorizing ? <>
        <Text style={{ color: muted }}>{t("pluginContinueInBrowser")}</Text>
        <View style={styles.actions}>
          <Action token={token} label={t("pluginOpenSignIn")} disabled={!auth?.url} onPress={openSignIn} />
          <Action token={token} label={t("pluginCancel")} disabled={!auth?.sessionId}
            onPress={() => { if (auth?.sessionId) void run({ type: "cancelLogin", sessionId: auth.sessionId }); }} />
        </View>
      </> : <View style={styles.actions}>
        <Action token={token} testID="codex-login" label={t(auth?.state === "reauth_required" ? "pluginSignInAgain" : signedIn ? "pluginSignOut" : "pluginSignIn")}
          primary={!signedIn} disabled={!plugin.enabled || busy} onPress={() => void run({ type: signedIn ? "logout" : "login" })} />
        <Action token={token} testID="codex-refresh" label={t("pluginRefresh")} disabled={!plugin.enabled || busy} onPress={() => void run({ type: "refresh" })} />
      </View>}
    </Section>
    <Section token={token} divider title={t("pluginAgentTools")}>
      <Text style={{ color }}>{`${t("pluginExecTitle")} · ${t("pluginExecDescription")}`}</Text>
      <Text style={{ color }}>{`${t("pluginCloudTitle")} · ${t("pluginCloudDescription")}`}</Text>
      {advanced ? <>
        <Action token={token} label={t("pluginExecutionDetails")} selected={details} onPress={() => setDetails(value => !value)} />
        {details ? <>
          <Text selectable style={{ color: muted }}>{receipt ? `${receipt.stage} · ${receipt.state}${receipt.exitCode === null ? "" : ` · ${receipt.exitCode}`}` : t("pluginRecentNoRecord")}</Text>
          {receiptFailure ? <FeedbackLine token={token} tone="error" message={receiptFailure.message} diagnostic={receiptFailure.diagnostic}
            testID="codex-receipt-error" labels={failureLabels} /> : null}
          {(output?.stderr ?? receipt?.stderr) ? <Text selectable style={{ color: muted }}>{output?.stderr ?? receipt?.stderr}</Text> : null}
          {(output?.stdout ?? receipt?.stdout) ? <Text selectable style={{ color: muted }}>{output?.stdout ?? receipt?.stdout}</Text> : null}
          {receipt?.outputFiles ? <Action token={token} label={t("pluginCopyOutputPaths")} onPress={() => {
            void client.copyText(`${receipt.outputFiles?.stdout}\n${receipt.outputFiles?.stderr}`)
              .catch(error => setFailure(presentFailure(error, translate)));
          }} /> : null}
        </> : null}
      </> : null}
    </Section>
    {advanced ? <Section token={token} divider title={`Codex CLI${state.cliVersion ? ` ${state.cliVersion}` : ""}`}>
      <Text style={{ color: muted }}>{t(state.installState === "checking" ? "pluginCliChecking"
        : state.installState === "installing" ? "pluginCliInstalling"
        : state.installState === "installed" ? "pluginCliInstalled" : "pluginCliAbsent")}</Text>
      <View style={styles.actions}>
        {state.installState === "installed" ? (
          <Action token={token} testID="codex-update" label={t(update === "install_cli_update" ? "pluginCliInstalling" : update === "check_cli_update"
            ? "pluginCliChecking" : state.cliUpdateAvailable ? "pluginCliInstall" : "pluginCliCheck") + (state.cliUpdateAvailable && !update ? ` ${state.latestCliVersion}` : "")}
            disabled={!plugin.enabled || busy} onPress={() => {
              const type = state.cliUpdateAvailable ? "install_cli_update" : "check_cli_update";
              setUpdate(type);
              void command({ type }).finally(() => setUpdate(undefined));
            }} />
        ) : (
          <Action token={token} testID="codex-install" primary
            label={t(state.installState === "installing" ? "pluginCliInstalling" : "pluginCliInstallLocked")}
            disabled={!plugin.enabled || busy || state.installState === "installing"} onPress={() => {
              setUpdate("install_cli");
              void command({ type: "install_cli" }).finally(() => setUpdate(undefined));
            }} />
        )}
      </View>
    </Section> : null}
    <Section token={token} divider title={t("pluginCloudDefaults")}>
      {signedIn ? <>
        <Action token={token} label={t("pluginCloudRefresh")} disabled={busy} onPress={() => void command({ type: "load_cloud_environments" })} />
        <View style={styles.actions}>
          {state.cloudEnvironments?.map(item => <Action key={item.id} token={token}
            label={`${item.name} · ${t(item.scope === "user" ? "pluginCloudPersonal" : item.scope === "workspace" ? "pluginCloudWorkspace" : "pluginCloudLegacy")}`}
            selected={selected?.id === item.id} onPress={() => {
              if (selected?.id !== item.id) setBranch("");
              setEnvironment(item.id);
            }} />)}
        </View>
        {state.cloudEnvironments?.length === 0 ? <Text style={{ color: muted }}>{t("pluginCloudEmpty")}</Text> : null}
      </> : <Text style={{ color: muted }}>{t("pluginCloudSignIn")}</Text>}
      {signedIn && advanced && selected?.scope === "legacy" ? <Field token={token} label={t("pluginBranch")} placeholder={t("pluginBranchCliDefault")} value={branch} onChangeText={setBranch} /> : null}
      {signedIn && selected && selected.scope !== "legacy" ? <Text style={{ color: muted }}>{t("pluginCloudSavedBranch")}</Text> : null}
      {signedIn && advanced && selected && selected.scope !== "legacy" && state.currentCloudSubmitUnsupported ? <Text style={{ color: muted }}>{t("pluginCloudCurrentUnavailable")}</Text> : null}
      {signedIn && catalogs.length ? <Action token={token} label={t("pluginSave")} primary disabled={!plugin.enabled || busy || !selected} onPress={() => {
        if (!selected) return;
        setConfirmation("");
        void command({ type: "save_cloud_defaults", environment: selected.id, branch: selected.scope === "legacy" ? branch.trim() : "" }).then(result => {
          if (result !== false) setConfirmation(t("pluginSettingsSaved"));
        });
      }} /> : null}
      {confirmation ? <Text accessibilityLiveRegion="polite" style={{ color }}>{confirmation}</Text> : null}
    </Section>
    {failure ? <FeedbackLine token={token} tone="error" message={failure.message} diagnostic={failure.diagnostic}
      testID="codex-error" labels={failureLabels} /> : null}
  </View>;
}

const styles = StyleSheet.create({
  sections: { gap: 12 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
});
