import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";

export const color = {
  ink: "#24363f",
  muted: "#526971",
  border: "#c5d0d4",
  accent: "#285e60",
  surface: "#f8fafb",
  canvas: "#edf1f3",
  error: "#8b302b",
};

export function Button({
  children,
  onPress,
  disabled,
  primary,
  label,
}: {
  children: ReactNode;
  onPress: () => void;
  disabled?: boolean;
  primary?: boolean;
  label?: string;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        primary && styles.primary,
        pressed && styles.pressed,
        disabled && styles.disabled,
      ]}
    >
      <Text style={[styles.buttonText, primary && styles.primaryText]}>
        {children}
      </Text>
    </Pressable>
  );
}

export function Notice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  return (
    <View style={[styles.notice, error && styles.errorNotice]}>
      <Text
        accessibilityLiveRegion="polite"
        style={error ? styles.error : styles.body}
      >
        {children}
      </Text>
    </View>
  );
}

export const styles = StyleSheet.create({
  title: {
    color: color.ink,
    fontFamily: "serif",
    fontSize: 32,
    lineHeight: 39,
  },
  section: {
    color: color.ink,
    fontFamily: "serif",
    fontSize: 24,
    lineHeight: 31,
  },
  body: { color: color.muted, fontSize: 15, lineHeight: 22 },
  error: { color: color.error, fontSize: 15, lineHeight: 22 },
  label: { color: color.ink, fontSize: 14, fontWeight: "600" },
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 },
  input: {
    backgroundColor: "white",
    color: color.ink,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 6,
    paddingHorizontal: 12,
    paddingVertical: 8,
    minHeight: 48,
    fontSize: 16,
  },
  button: {
    minHeight: 48,
    paddingVertical: 8,
    paddingHorizontal: 12,
    justifyContent: "center",
    alignItems: "center",
    backgroundColor: color.surface,
    borderWidth: 1,
    borderRadius: 6,
    borderColor: color.border,
  },
  buttonText: { color: color.ink, fontSize: 15, fontWeight: "600" },
  primary: { backgroundColor: color.accent, borderColor: color.accent },
  primaryText: { color: "white" },
  pressed: { opacity: 0.78 },
  disabled: { opacity: 0.44 },
  notice: { backgroundColor: "#e1ebeb", borderRadius: 6, padding: 12 },
  errorNotice: { backgroundColor: "#f6e8e5" },
});
