import { useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from "react-native";
import type { EdgeInsets } from "react-native-safe-area-context";
import type { Labels } from "../../shared/i18n/catalog";
import type { ForegroundTaskView } from "../../shared/protocol";
import { presentFailure, type BusinessClient, type FailurePresentation } from "../client";
import { LANDSCAPE } from "../orientation";
import { MONO_FONT } from "../font";
import { createTranslator, formatMessage } from "../../shared/i18n/messages";
import { FailureLine } from "../management/controls";
import type { TokenResolver } from "../face/face-drawing";
import { styles } from "./conversation-styles";
import { StageButton } from "./stage-controls";
import { buildQuestionAnswers, type InteractionQuestion } from "./task-interaction-answers";

function approvalLabel(details: Record<string, unknown>, labels: Labels, translate: (text: string) => string): string {
  if (typeof details.title === "string") return details.title;
  switch (details.toolName) {
    case "edit":
    case "write":
    case "write_file": return details.willOverwrite ? labels.overwriteFile : labels.createFile;
    case "read":
    case "read_file": return labels.readFile;
    case "bash": return labels.runALocalShellCommand;
    default: return translate(formatMessage("executeAction", { action: details.toolName ?? labels.localAction }));
  }
}

export function TaskInteraction({ client, task, stop, attribution, queueCount, insets, token, labels, translate }: {
  client: BusinessClient; task: Omit<NonNullable<ForegroundTaskView["interaction"]>, "arrivedAt">;
  stop: () => Promise<unknown>; attribution?: string; insets: EdgeInsets; token: TokenResolver; labels: Labels;
  translate: (text: string) => string;
  queueCount: number;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [failure, setFailure] = useState<FailurePresentation>();
  const [pending, setPending] = useState(false);
  const [viewportHeight, setViewportHeight] = useState(Infinity);
  const pendingAction = useRef(false);
  const approval = task.kind === "approval";
  const compactQuestion = Platform.OS === "android" && !approval && viewportHeight < 150;
  const details = task.details;
  const questions = Array.isArray(details.questions) ? details.questions.filter((question): question is InteractionQuestion =>
    question && typeof question.id === "string" && typeof question.question === "string") : [];
  const primary = approval ? approvalLabel(details, labels, translate) : "";
  const command = details.command ?? details.message ?? details.path ?? details.toolName ?? labels.localAction;
  const foreground = token("stage-fg");
  const muted = token("stage-muted");
  const border = token("stage-pill-border");
  const t = useMemo(() => createTranslator(translate), [translate]);
  const canAnswer = questions.length > 0 && questions.every(question =>
    Boolean(selected[question.id]?.length) || Boolean(answers[question.id]?.trim()));

  async function perform(operation: () => Promise<unknown>) {
    if (pendingAction.current) return;
    pendingAction.current = true;
    setPending(true);
    setFailure(undefined);
    try { await operation(); }
    catch (error) { setFailure(presentFailure(error, translate)); }
    pendingAction.current = false;
    setPending(false);
  }

  function cancel() { void perform(stop); }
  function toggleOption(questionId: string, label: string) {
    setSelected(current => {
      const labels = current[questionId] ?? [];
      return { ...current, [questionId]: labels.includes(label)
        ? labels.filter(item => item !== label)
        : [...labels, label] };
    });
  }
  function respond(allow: boolean) {
    void perform(() => client.respond(task.taskId, task.id, approval
      ? { outcome: allow ? "allowed-once" : "rejected" }
      : { answers: buildQuestionAnswers(questions, selected, answers) }));
  }

  return (
    <Modal transparent visible supportedOrientations={LANDSCAPE} onRequestClose={cancel}>
      <KeyboardAvoidingView behavior="padding" style={styles.layout}>
        <View onLayout={event => setViewportHeight(event.nativeEvent.layout.height)}
          style={[styles.overlay, compactQuestion && styles.compactOverlay, { paddingTop: insets.top + (compactQuestion ? 0 : 18),
            paddingBottom: insets.bottom + (compactQuestion ? 0 : 18),
            paddingHorizontal: Math.max(insets.left, insets.right) + 16, backgroundColor: token("backdrop") }]}>
          <View accessibilityViewIsModal style={[styles.panel, compactQuestion && styles.compactQuestion,
            { backgroundColor: token("ask-bar-bg"), borderColor: border }]}>
            <View style={[styles.panelBody, compactQuestion && styles.compactQuestionBody]}>
              {!compactQuestion ? (
                <Text accessibilityRole="header" style={[styles.title, { color: foreground }]}>
                  {approval ? labels.allowThisAction : labels.luluNeedsYourAnswer}
                </Text>
              ) : null}
              {attribution ? <View style={styles.attribution}>
                <Text testID="interaction-attribution" style={{ color: muted }}>{attribution}</Text>
                {queueCount > 1 ? <Text testID="interaction-queue-badge" style={{ color: muted }}>{`1 / ${queueCount}`}</Text> : null}
              </View> : null}
              <ScrollView style={styles.panelContent} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets
                contentContainerStyle={styles.interaction}>
                {approval ? (
                  <>
                    <Text style={[styles.subtitleText, { color: foreground, fontWeight: "500" }]}>{String(primary)}</Text>
                    <Text selectable style={[styles.subtitleText, { color: foreground }]}>{String(command)}</Text>
                    {details.operation === "write" ? (
                      <>
                        <Text style={{ color: muted }}>{labels.contentToWrite}</Text>
                        <Text selectable style={{ color: foreground, fontFamily: MONO_FONT }}>
                          {String(details.content ?? "")}
                        </Text>
                      </>
                    ) : null}
                    <Text style={{ color: muted }}>{labels.allowThisActionOnceYouCanDecline}</Text>
                  </>
                ) : questions.map(question => (
                  <View key={question.id} style={styles.interaction}>
                    <Text style={[styles.subtitleText, { color: foreground }]}>{question.question}</Text>
                    {question.options?.length ? (
                      <View style={styles.options}>
                        {question.options.map((option, index) => {
                          const checked = selected[question.id]?.includes(option.label) ?? false;
                          return (
                            <Pressable key={`${question.id}-${index}`} testID={`interaction-option-${question.id}-${index}`}
                              accessibilityRole="checkbox" accessibilityLabel={option.label} accessibilityState={{ checked }}
                              onPress={() => toggleOption(question.id, option.label)}
                              style={({ pressed }) => [styles.option, {
                                borderColor: checked ? token("eye-core") : border,
                                backgroundColor: checked ? token("stage-pill-bg") : "transparent",
                                opacity: pressed ? 0.74 : 1,
                              }]}>
                              <Text style={[styles.optionLabel, { color: foreground }]}>{option.label}</Text>
                              {checked ? <Text style={[styles.optionMark, { color: token("eye-core") }]}>✓</Text> : null}
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : null}
                    <TextInput accessibilityLabel={question.question}
                      placeholder={question.options?.length ? t("interactionOtherAnswerPlaceholder") : t("interactionAnswerPlaceholder")}
                      placeholderTextColor={muted}
                      style={[styles.answer, { color: foreground, borderColor: border }]}
                      keyboardAppearance="dark"
                      disableFullscreenUI value={answers[question.id] ?? ""} onChangeText={value => setAnswers(current => ({ ...current, [question.id]: value }))} />
                  </View>
                ))}
                <FailureLine token={token} failure={failure} testID="interaction-error" t={t} />
              </ScrollView>
            </View>
            <View style={[styles.panelActions, compactQuestion && styles.compactQuestionActions]}>
              <StageButton label={approval ? labels.decline : labels.stopTask} token={token} disabled={pending}
                action={approval ? () => respond(false) : cancel} />
              <StageButton label={pending ? t("interactionSubmitting") : approval ? labels.allowOnce : labels.submitAnswer}
                token={token} primary disabled={pending || (!approval && !canAnswer)}
                action={() => respond(true)} />
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
