import { MIOT_REGIONS, type UserActionRef } from "@lulu/contracts";
import { HOME_SOURCE_IDS } from "@lulu/home-devices";
import type { PreferenceUpdate } from "../../shared/preferences.js";
import type {
  ActionClientCommand,
  BusinessClientCommand,
  ClientCommand,
  HomeControl,
  ModelCredentialsInput,
  PluginControl,
  ScheduleControl,
  VoiceControl,
} from "../../shared/protocol/index.js";

type BusinessCommandType = BusinessClientCommand["type"];
type ActionCommandType = ActionClientCommand["type"];
type UnknownRecord = Record<string, unknown>;
type Validator = (value: unknown) => boolean;

function isRecord(value: unknown): value is UnknownRecord {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

const text = (value: unknown): value is string => typeof value === "string";
const identifier = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const boolean: Validator = value => typeof value === "boolean";
const finiteNumber: Validator = value => typeof value === "number" && Number.isFinite(value);
const nonNegativeInteger: Validator = value => Number.isInteger(value) && (value as number) >= 0;
const present: Validator = value => value !== undefined;

function literal(...values: readonly string[]): Validator {
  return value => typeof value === "string" && values.includes(value);
}

function shape(required: Readonly<Record<string, Validator>>, optional: Readonly<Record<string, Validator>> = {}) {
  // 只校验声明字段；允许协议携带额外字段，避免为无关扩展反复放宽校验器。
  return (value: unknown): boolean => {
    if (!isRecord(value)) return false;
    if (!Object.entries(required).every(([key, validate]) => validate(value[key]))) return false;
    return Object.entries(optional).every(([key, validate]) => value[key] === undefined || validate(value[key]));
  };
}

function variant(schemas: Readonly<Record<string, Validator>>): Validator {
  // 以 type 作为判别字段，再交给对应子形状校验，确保联合类型不会串用字段。
  return value => {
    if (!isRecord(value) || !identifier(value.type) || !Object.prototype.hasOwnProperty.call(schemas, value.type)) {
      return false;
    }
    return schemas[value.type](value);
  };
}

const language = literal("en-US", "zh-CN");
const homeSource = literal(...HOME_SOURCE_IDS);
const miotRegion = literal(...MIOT_REGIONS);
const ptzDirection = literal("left", "right", "up", "down");

const voiceControlShapes = {
  start: shape({}),
  restart: shape({}),
  retryWake: shape({}),
  end: shape({}),
  interrupt: shape({}),
  clear: shape({}),
  preview: shape({ voiceId: identifier }),
  provider: shape({ value: identifier }),
  apiKey: shape({ value: text }),
  voiceId: shape({ value: text }),
  endpoint: shape({ value: text }),
  wake: shape({ enabled: boolean }),
  mute: shape({ enabled: boolean }),
} satisfies Record<VoiceControl["type"], Validator>;

const homeControlShapes = {
  configure: shape({ settings: isRecord }),
  source: shape({ source: homeSource, enabled: boolean }),
  "miot.start": shape({ region: miotRegion }),
  "miot.cancel": shape({}),
  "miot.logout": shape({}),
  device: shape({ command: isRecord }),
  layout: shape({ id: identifier, patch: isRecord }),
  "layout.move": shape({ id: identifier, offset: finiteNumber }),
  "layout.swap": shape({ roomId: identifier, sourceId: identifier, targetId: identifier }),
  "room.power": shape({ roomId: identifier, on: boolean }),
  "video.start": shape({ region: text }),
  "video.credentials": shape({ account: text, password: text, region: text, attempt: nonNegativeInteger }),
  "video.answer": shape({ answer: text, attempt: nonNegativeInteger }),
  "video.cancel": shape({ attempt: nonNegativeInteger }),
  "video.refreshCaptcha": shape({ attempt: nonNegativeInteger }),
  "video.resend": shape({ attempt: nonNegativeInteger }),
  "video.resume": shape({ attempt: nonNegativeInteger }),
  "video.logout": shape({}),
  "camera.open": shape({ did: identifier, sequence: nonNegativeInteger }),
  "camera.ptz": shape({ did: identifier, sessionId: identifier, direction: ptzDirection }),
  "camera.close": shape({ sequence: nonNegativeInteger }),
  connect: shape({}),
} satisfies Record<HomeControl["type"], Validator>;

const scheduleControlShapes = {
  create: shape({ rule: isRecord }),
  update: shape({ id: identifier, patch: isRecord }),
  enable: shape({ id: identifier, enabled: boolean }),
  cancel: shape({ id: identifier }),
  delete: shape({ id: identifier }),
  run: shape({ id: identifier }),
  settings: shape({ patch: isRecord }),
  "quiet.add": shape({ window: isRecord }),
  "quiet.update": shape({ id: identifier, patch: isRecord }),
  "quiet.remove": shape({ id: identifier }),
  "quiet.toggle": shape({ enabled: boolean }),
  "github.save": shape({ value: text }),
  permission: shape({}),
  exactAlarm: shape({}),
  "github.clear": shape({}),
  "github.verify": shape({}),
} satisfies Record<ScheduleControl["type"], Validator>;

const pluginControlShapes = {
  refresh: shape({}),
  enable: shape({ enabled: boolean }),
  configure: shape({ enabled: boolean, values: value => isRecord(value) && Object.values(value).every(text) }),
  command: shape({ command: present }),
  login: shape({}),
  cancelLogin: shape({ sessionId: identifier }),
  logout: shape({}),
  resumeStage: shape({}),
  exitStage: shape({}),
  stageCrash: shape({
    revision: nonNegativeInteger,
    slot: literal("StageCanvas", "StageCompanion", "StageCapsule", "StageDrawer", "StageAdapter"),
    failure: shape({ stage: identifier, reason: text }, {
      code: value => typeof value === "string" || typeof value === "number",
    }),
  }),
} satisfies Record<PluginControl["type"], Validator>;

const pluginControl: Validator = value => isRecord(value)
  && identifier(value.id)
  && variant(pluginControlShapes)(value);

const preferenceValues: Record<PreferenceUpdate["key"], Validator> = {
  language: literal("zh-CN", "en-US", "system"),
  appearance: literal("light", "dark", "system"),
  wakeGuideDismissed: boolean,
  taskApprovalMode: literal("ask", "local_auto", "yolo"),
};

const preferenceUpdate: Validator = value => {
  // key 必须来自已知偏好表，并由对应 key 的校验器检查 value，避免任意键写入存储。
  if (!isRecord(value) || !identifier(value.key)
    || !Object.prototype.hasOwnProperty.call(preferenceValues, value.key)) return false;
  return preferenceValues[value.key as PreferenceUpdate["key"]](value.value);
};

const modelCredentialsInput: Validator = shape({ providerId: identifier }, {
  apiKey: text, modelId: text, custom: isRecord, setActive: boolean,
});

const interactionAnswer: Validator = value => {
  if (!isRecord(value)) return false;
  if ("answers" in value) {
    return Array.isArray(value.answers) && value.answers.every(answer => isRecord(answer)
      && identifier(answer.id) && Array.isArray(answer.selected) && answer.selected.every(text)
      && (answer.custom === undefined || text(answer.custom)));
  }
  if ("cancelled" in value) return value.cancelled === true;
  if ("outcome" in value) {
    return literal("allowed-once", "rejected", "cancelled")(value.outcome)
      && (value.userAction === undefined || isRecord(value.userAction));
  }
  return false;
};

// 每个命令的校验形状与副作用标记放在一起：action 为 true 时必须携带新一轮 UI 动作凭据。
const commandTable = {
  "face.presence": { action: false, shape: shape({ active: boolean }, { motion: boolean }) },
  "voice.presence": { action: false, shape: shape({ space: literal("face", "voice", "other"), language }) },
  "voice.control": { action: true, shape: shape({ input: variant(voiceControlShapes) }) },
  "preferences.update": { action: true, shape: shape({ update: preferenceUpdate }) },
  "schedule.control": { action: true, shape: shape({ input: variant(scheduleControlShapes) }) },
  "schedule.runs": { action: false, shape: shape({ ruleId: identifier }) },
  "schedule.preview": { action: false, shape: shape({ expression: text }) },
  "schedule.clearFocus": { action: false, shape: shape({ event: identifier }) },
  "schedule.snapshot": { action: false, shape: shape({}) },
  "schedule.cancelInteraction": { action: false, shape: shape({ taskId: identifier, interactionId: identifier }) },
  "home.presence": { action: false, shape: shape({ visible: boolean, language }) },
  "home.control": { action: true, shape: shape({ input: variant(homeControlShapes) }) },
  "home.refresh": { action: false, shape: shape({}) },
  "plugin.control": { action: true, shape: shape({ input: pluginControl }) },
  "plugin.snapshots": { action: false, shape: shape({}) },
  "plugin.calibration": { action: true, shape: shape({ open: boolean, sequence: nonNegativeInteger }) },
  "agent.send": { action: true, shape: shape({ prompt: text, language }) },
  "agent.stop": { action: false, shape: shape({ requestId: identifier }) },
  "agent.message": { action: true, shape: shape({ taskId: identifier, message: text, behavior: literal("steer", "followUp") }) },
  "agent.respond": { action: false, shape: shape({ taskId: identifier, interactionId: identifier, answer: interactionAnswer }) },
  "agent.newConversation": { action: true, shape: shape({}) },
  "agent.adoptConversation": { action: true, shape: shape({ sessionId: identifier }) },
  "models.refresh": { action: false, shape: shape({ providerId: identifier }) },
  "models.save": { action: true, shape: shape({ input: modelCredentialsInput }) },
  "models.select": { action: true, shape: shape({ providerId: identifier, modelId: identifier }, { addCustomModel: boolean }) },
  "models.remove": { action: true, shape: shape({ providerId: identifier }) },
  "models.oauth.start": { action: true, shape: shape({ providerId: identifier }) },
  "models.oauth.callback": { action: false, shape: shape({ requestId: identifier, callbackUrl: identifier }) },
  "models.oauth.cancel": { action: false, shape: shape({ requestId: identifier }) },
  "oauth.callback": { action: false, shape: shape({ url: identifier }) },
  "tasks.page": { action: false, shape: shape({ offset: nonNegativeInteger }) },
  "tasks.details": { action: false, shape: shape({ taskId: identifier }) },
} satisfies {
  [K in BusinessCommandType]: {
    action: K extends ActionCommandType ? true : false;
    shape: Validator;
  };
};

export interface ClientCommandContext {
  readonly generation: string;
  claimCameraSequence(sequence: number): void;
  claimCalibrationSequence(sequence: number): boolean;
  calibrationOwner(): string | undefined;
  setCalibrationOwner(generation: string | undefined): void;
}

export type ClientCommandHandlers = {
  [Type in BusinessCommandType]: (
    command: Extract<BusinessClientCommand, { type: Type }>,
    context: ClientCommandContext,
  ) => unknown | Promise<unknown>;
};

export function clientCommandError(stage: string, code: string, message: string, cause?: unknown): Error {
  const error = cause === undefined ? new Error(message) : new Error(message, { cause });
  return Object.assign(error, { stage, code });
}

export function parseClientCommand(raw: string): ClientCommand {
  // 这里只确认 JSON 与命令信封；具体业务字段在 attach/detach 分流后按命令类型校验。
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (cause) {
    throw clientCommandError("client.command", "ERR_INVALID_MOBILE_COMMAND", "Invalid mobile client command JSON", cause);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
    || typeof (parsed as { type?: unknown }).type !== "string"
    || (parsed as { type: string }).type.length === 0) {
    throw clientCommandError("client.command", "ERR_INVALID_MOBILE_COMMAND", "Invalid mobile client command envelope");
  }
  return parsed as ClientCommand;
}

export function validateClientCommandShape(command: BusinessClientCommand): void {
  if (!commandTable[command.type].shape(command)) {
    throw clientCommandError(
      "client.command",
      "ERR_INVALID_MOBILE_COMMAND",
      `Invalid ${command.type} command`,
    );
  }
}

export function requiresUiAction(type: string): type is ActionCommandType {
  return Object.prototype.hasOwnProperty.call(commandTable, type)
    && commandTable[type as BusinessCommandType].action;
}
