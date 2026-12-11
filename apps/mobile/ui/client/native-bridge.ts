import { requireNativeModule } from "expo";

interface LuluHost {
  systemLanguage(): string;
  start(): Promise<string>;
  request(command: string): Promise<string>;
  copyText(text: string): Promise<void>;
  restoreKeyboardFocus(viewTag: number): Promise<boolean>;
}

function luluHost(): LuluHost {
  return requireNativeModule<LuluHost>("LuluHost");
}

export function readSystemLanguage(): string {
  return luluHost().systemLanguage();
}

export function restoreAndroidKeyboardFocus(viewTag: number): Promise<boolean> {
  return luluHost().restoreKeyboardFocus(viewTag);
}

export function startHost(): Promise<string> {
  return luluHost().start();
}

export function requestHost(command: string): Promise<string> {
  return luluHost().request(command);
}

export function copyTextToHost(text: string): Promise<void> {
  return luluHost().copyText(text);
}
