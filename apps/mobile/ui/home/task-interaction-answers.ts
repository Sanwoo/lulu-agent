export interface InteractionQuestion {
  id: string;
  question: string;
  options?: ReadonlyArray<{ label: string }>;
}

export interface QuestionAnswer {
  id: string;
  selected: string[];
  custom?: string;
}

/**
 * 按问题原顺序生成回执。选项协议没有独立标识，`selected` 直接使用 label；
 * 自定义文本只在用户实际提供时出现，避免改变原有 answers 形状。
 */
export function buildQuestionAnswers(
  questions: readonly InteractionQuestion[],
  selected: Readonly<Record<string, readonly string[]>>,
  custom: Readonly<Record<string, string>>,
): QuestionAnswer[] {
  return questions.map(question => {
    const customAnswer = custom[question.id];
    return {
      id: question.id,
      selected: [...(selected[question.id] ?? [])],
      ...(customAnswer === undefined ? {} : { custom: customAnswer }),
    };
  });
}
