import { TEXT } from "../../font";
import type { AppLocale } from "../../../shared/i18n/messages";
import { useEffect, useState } from "react";
import { Image, ScrollView, StyleSheet, Text, View } from "react-native";
import type { HomeControl, HomeView } from "../../../shared/protocol";
import { Action, Field, SelectRow, type SpaceTheme } from "../controls";

export function VideoLogin({ token, labels, video, language, run }: SpaceTheme & {
  video: HomeView["video"]; wide: boolean; language: AppLocale; run: (input: HomeControl) => Promise<boolean>;
}) {
  const { login } = video;
  const [account, setAccount] = useState(login.account);
  const [password, setPassword] = useState("");
  const [answer, setAnswer] = useState("");
  const [region, setRegion] = useState(login.region);
  const local = (zh: string, en: string) => language === "zh-CN" ? zh : en;
  const foreground = token("foreground");
  const muted = token("muted-foreground");
  const regionOptions = [
    { id: "cn", label: labels.mainlandChina }, { id: "de", label: labels.europe },
    { id: "i2", label: labels.india }, { id: "ru", label: labels.russia },
    { id: "sg", label: labels.singapore }, { id: "us", label: labels.unitedStates },
  ] as const;

  useEffect(() => { setAnswer(""); }, [login.captchaImage, login.step]);

  function submit() {
    if (login.step === "credentials") {
      void run({ type: "video.credentials", account, password, region, attempt: login.attempt });
      setPassword("");
    } else if (login.step === "continuing") void run({ type: "video.resume", attempt: login.attempt });
    else void run({ type: "video.answer", answer, attempt: login.attempt });
  }

  return <ScrollView style={styles.page} contentContainerStyle={styles.content}
    keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
    <View style={styles.sheet}>
      <Text accessibilityRole="header" style={[styles.title, { color: foreground }]}>{local("连接米家视频", "Connect Xiaomi video")}</Text>
      {login.step === "credentials" ? <>
        <Field token={token} label={local("米家账号", "Xiaomi account")} value={account} onChangeText={setAccount} />
        <Field token={token} label={local("密码", "Password")} secureTextEntry value={password} onChangeText={setPassword} />
        <Text style={{ color: muted }}>{labels.chooseTheSameRegionAsInThe}</Text>
        <SelectRow token={token} testID="video-login-region" label={local("地区", "Region")} value={regionOptions.find(option => option.id === region)?.label ?? ""}
          selectedId={region} options={regionOptions} onSelect={id => setRegion(id)} disabled={login.busy} />
      </> : login.step === "captcha" ? <>
        {login.captchaImage ? <Image style={styles.captcha} source={{ uri: login.captchaImage }} resizeMode="contain"
          accessibilityLabel={local("图形验证码", "CAPTCHA image")} /> : null}
        <Field token={token} label={local("图形验证码", "CAPTCHA")} value={answer} onChangeText={setAnswer} />
        <Action token={token} label={local("换一张", "Refresh CAPTCHA")} disabled={login.busy}
          onPress={() => void run({ type: "video.refreshCaptcha", attempt: login.attempt })} />
      </> : login.step === "two_factor" ? <>
        <Text style={{ color: muted }}>{login.destination}</Text>
        <Field token={token} label={local("安全验证码", "Verification code")} value={answer} onChangeText={setAnswer} />
        <Action token={token} label={login.smsCountdown > 0 ? `${local("重新发送", "Resend")} · ${login.smsCountdown}s` : local("发送验证码", "Send code")}
          disabled={login.busy || login.smsCountdown > 0} onPress={() => void run({ type: "video.resend", attempt: login.attempt })} />
      </> : <Text style={{ color: muted }}>{local("继续完成小米账号验证", "Continue Xiaomi account verification")}</Text>}
      {login.error ? <Text selectable accessibilityLiveRegion="polite" style={{ color: foreground }}>{login.error}</Text> : null}
      <View style={styles.actions}>
        <Action testID="video-login-submit" token={token} primary disabled={login.busy || (login.step === "credentials" ? !account.trim() || !password :
          login.step !== "continuing" && !answer.trim())} label={login.busy ? labels.refreshing : login.step === "credentials"
          ? local("登录视频账号", "Sign in to video") : login.step === "continuing" ? local("继续验证", "Continue verification") : local("提交验证码", "Submit code")}
          onPress={submit} />
        {login.canResume && login.error && login.step !== "continuing" ? <Action token={token} disabled={login.busy}
          label={local("继续上一步", "Resume verification")} onPress={() => void run({ type: "video.resume", attempt: login.attempt })} /> : null}
        <Action testID="video-login-back" token={token} label={labels.back} onPress={() => void run({ type: "video.cancel", attempt: login.attempt })} />
      </View>
    </View>
  </ScrollView>;
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  content: { alignItems: "center", paddingBottom: 12 },
  sheet: { width: "100%", maxWidth: 560, gap: 12 },
  title: { ...TEXT.sectionTitle },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 8, alignItems: "center" },
  captcha: { width: 200, height: 80 },
});
