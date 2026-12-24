import { lexer, type MarkedToken } from "marked";
import { Fragment, useMemo, type ReactNode } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import type { TokenResolver } from "../face/face-drawing";
import { RADIUS } from "../radius";
import { MONO_FONT, TEXT } from "../font";

export function MarkdownReply({ reply, token, onError }: { reply: string; token: TokenResolver; onError: (error: unknown) => void }) {
  const document = useMemo(() => lexer(reply) as MarkedToken[], [reply]);
  const foreground = token("foreground");
  const border = token("border");
  const code = [styles.code, { backgroundColor: token("muted") }];

  function inline(tokens: MarkedToken[]): ReactNode {
    return tokens.map((part, index) => {
      switch (part.type) {
        case "link": {
          const open = /^(https?:\/\/|mailto:)/i.test(part.href);
          return <Text key={index} accessibilityRole={open ? "link" : undefined}
            onPress={open ? () => void Linking.openURL(part.href).catch(onError) : undefined}
            style={{ color: token("primary"), textDecorationLine: "underline" }}>{inline(part.tokens as MarkedToken[])}</Text>;
        }
        case "strong":
        case "em":
        case "del":
          return <Text key={index} style={styles[part.type]}>{inline(part.tokens as MarkedToken[])}</Text>;
        case "codespan": return <Text key={index} style={code}>{part.text}</Text>;
        case "br": return "\n";
        case "checkbox": return part.checked ? "☑ " : "☐ ";
        case "text": return part.tokens ? <Fragment key={index}>{inline(part.tokens as MarkedToken[])}</Fragment> : part.text;
        case "escape":
        case "image": return part.text;
        default: return part.raw;
      }
    });
  }

  function blocks(tokens: MarkedToken[]): ReactNode {
    return tokens.map((part, index) => {
      switch (part.type) {
        case "space":
        case "def": return null;
        case "hr": return <View key={index} style={{ height: StyleSheet.hairlineWidth, backgroundColor: border }} />;
        case "heading": return <Text key={index} selectable accessibilityRole="header"
          style={[styles.prose, { color: foreground, fontSize: part.depth < 3 ? 19 : 16, fontWeight: "600" }]}>
          {inline(part.tokens as MarkedToken[])}
        </Text>;
        case "paragraph":
        case "text": return <Text key={index} selectable style={[styles.prose, { color: foreground }]}>
          {part.tokens ? inline(part.tokens as MarkedToken[]) : part.text}
        </Text>;
        case "code": return <Text key={index} selectable style={[styles.codeBlock, code, { color: foreground }]}>{part.text}</Text>;
        case "list": return <View key={index} style={styles.group}>{part.items.map((item, itemIndex) =>
          <View key={itemIndex} style={styles.listRow}>
            <Text style={[styles.prose, { color: foreground }]}>{part.ordered ? `${Number(part.start) + itemIndex}.` : "•"}</Text>
            <View style={[styles.group, styles.grow]}>{blocks(item.tokens as MarkedToken[])}</View>
          </View>)}
        </View>;
        case "blockquote": return <View key={index} style={[styles.group, styles.quote, { borderColor: border }]}>
          {blocks(part.tokens as MarkedToken[])}
        </View>;
        case "table": return <ScrollView key={index} horizontal>
          <View style={{ borderColor: border, borderWidth: StyleSheet.hairlineWidth }}>
            {[part.header, ...part.rows].map((row, rowIndex) => <View key={rowIndex} style={styles.tableRow}>
              {row.map((cell, column) => <Text key={column} selectable style={[styles.cell, { color: foreground, borderColor: border,
                textAlign: cell.align ?? "left", fontWeight: cell.header ? "600" : "400" }]}>{inline(cell.tokens as MarkedToken[])}</Text>)}
            </View>)}
          </View>
        </ScrollView>;
        default: return <Text key={index} selectable style={[styles.prose, { color: foreground }]}>{inline([part])}</Text>;
      }
    });
  }

  return <View style={styles.group}>{blocks(document)}</View>;
}

const styles = StyleSheet.create({
  group: { gap: 8, minWidth: 0 },
  grow: { flex: 1 },
  prose: { ...TEXT.body },
  strong: { fontWeight: "600" },
  em: { fontStyle: "italic" },
  del: { textDecorationLine: "line-through" },
  code: { fontFamily: MONO_FONT, fontSize: 13 },
  codeBlock: { padding: 12, borderRadius: RADIUS.small },
  listRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  quote: { borderLeftWidth: 3, paddingLeft: 12 },
  tableRow: { flexDirection: "row" },
  cell: { width: 130, padding: 8, borderWidth: StyleSheet.hairlineWidth },
});
