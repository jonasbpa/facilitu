import { formatMoneyInput, maskMoneyInput } from '@facilitu/domain';
import { radius, space } from '@facilitu/tokens';
import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronDown, ChevronRight, X } from 'lucide-react-native';
import { type ComponentType, type ReactNode, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  type StyleProp,
  Text as RNText,
  type TextStyle,
  TextInput,
  type TextInputProps,
  View,
  type ViewStyle,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useT } from '../lib/i18n';
import { type ColorName, faces, useTheme } from '../lib/theme';

type TextVariant =
  'displayBalance' | 'displayTitle' | 'heading' | 'body' | 'bodyStrong' | 'amount' | 'caption';

const faceOf: Record<TextVariant, string> = {
  displayBalance: faces.displayBold,
  displayTitle: faces.displayTitle,
  heading: faces.semibold,
  body: faces.regular,
  bodyStrong: faces.semibold,
  amount: faces.medium,
  caption: faces.medium,
};

/** Every string on screen: a typography token and a color token, never literals. */
export function Text({
  variant = 'body',
  color = 'ink',
  upper = false,
  tabular = false,
  numberOfLines,
  style,
  children,
  onPress,
  selectable,
}: {
  variant?: TextVariant;
  color?: ColorName;
  /** Captions are uppercase in headers ("VENCE 05 DEZ") and sentence case in helper text. */
  upper?: boolean;
  tabular?: boolean;
  numberOfLines?: number;
  style?: StyleProp<TextStyle>;
  children: ReactNode;
  onPress?: () => void;
  selectable?: boolean;
}) {
  const { colors, typography } = useTheme();
  const token = typography[variant];
  return (
    <RNText
      numberOfLines={numberOfLines}
      selectable={selectable}
      onPress={onPress}
      style={[
        {
          color: colors[color],
          fontFamily: faceOf[variant],
          fontSize: token.fontSize,
          lineHeight: token.lineHeight,
          letterSpacing: token.letterSpacing,
          ...(upper ? { textTransform: 'uppercase' as const } : {}),
          ...(tabular ? { fontVariant: ['tabular-nums' as const] } : {}),
        },
        style,
      ]}
    >
      {children}
    </RNText>
  );
}

/** A tappable piece of text, for links inside a card or a sentence. */
export function LinkText({ children, onPress }: { children: ReactNode; onPress: () => void }) {
  return (
    <Text
      color="link"
      onPress={onPress}
      style={{ textDecorationLine: 'underline', paddingVertical: 2 }}
    >
      {children}
    </Text>
  );
}

export function Col({
  gap = 0,
  style,
  children,
}: {
  gap?: number;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  return <View style={[{ gap }, style]}>{children}</View>;
}

export function Row({
  gap = space[2],
  align = 'center',
  justify,
  wrap = false,
  style,
  children,
}: {
  gap?: number;
  align?: ViewStyle['alignItems'];
  justify?: ViewStyle['justifyContent'];
  wrap?: boolean;
  style?: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  return (
    <View
      style={[
        {
          flexDirection: 'row',
          alignItems: align,
          gap,
          ...(justify ? { justifyContent: justify } : {}),
          ...(wrap ? { flexWrap: 'wrap' as const } : {}),
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

export function Divider() {
  const { colors } = useTheme();
  return <View style={{ height: 1, backgroundColor: colors.line }} />;
}

/**
 * A page body: scrolls, pulls to refresh every query on screen, and keeps the side gutter. Money
 * screens refetch through the query client, so no screen wires this by hand.
 */
export function Screen({
  children,
  scroll = true,
  footer,
}: {
  children: ReactNode;
  scroll?: boolean;
  /** Stays above the keyboard, below the scrolling part. */
  footer?: ReactNode;
}) {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const fetching = useIsFetching() > 0;
  const [pulled, setPulled] = useState(false);
  const insets = useSafeAreaInsets();

  async function refresh() {
    setPulled(true);
    await queryClient.invalidateQueries({ refetchType: 'active' });
    setPulled(false);
  }

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.surface }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={Platform.OS === 'ios' ? 96 : 0}
    >
      {scroll ? (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={{ padding: space[4], gap: space[6], paddingBottom: space[8] }}
          refreshControl={
            <RefreshControl
              refreshing={pulled && fetching}
              onRefresh={() => void refresh()}
              tintColor={colors.brand}
              colors={[colors.brand]}
            />
          }
        >
          {children}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }}>{children}</View>
      )}
      {footer ? (
        <View
          style={{
            padding: space[3],
            paddingBottom: Math.max(space[3], insets.bottom),
            borderTopWidth: 1,
            borderTopColor: colors.line,
            backgroundColor: colors.surfaceRaised,
          }}
        >
          {footer}
        </View>
      ) : null}
    </KeyboardAvoidingView>
  );
}

export function Card({
  children,
  gap = space[3],
  style,
}: {
  children: ReactNode;
  gap?: number;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={[
        {
          backgroundColor: colors.surfaceRaised,
          borderColor: colors.line,
          borderWidth: 1,
          borderRadius: radius.lg,
          padding: space[4],
          gap,
        },
        style,
      ]}
    >
      {children}
    </View>
  );
}

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'dangerGhost';

/** A button triggers one action and is labelled with a pt-BR verb (design system). */
export function Button({
  children,
  onPress,
  variant = 'primary',
  size = 'md',
  loading = false,
  disabled = false,
  icon: Icon,
  grow = false,
}: {
  children: ReactNode;
  onPress: () => void;
  variant?: ButtonVariant;
  size?: 'sm' | 'md';
  loading?: boolean;
  disabled?: boolean;
  icon?: ComponentType<{ size: number; color: string; strokeWidth: number }>;
  grow?: boolean;
}) {
  const { colors } = useTheme();
  const look: Record<
    ButtonVariant,
    { fill: string; pressed: string; ink: ColorName; line: string }
  > = {
    primary: {
      fill: colors.brand,
      pressed: colors.brandHover,
      ink: 'onBrand',
      line: colors.brand,
    },
    secondary: {
      fill: colors.surfaceRaised,
      pressed: colors.surfaceSunken,
      ink: 'ink',
      line: colors.lineStrong,
    },
    ghost: {
      fill: 'transparent',
      pressed: colors.surfaceSunken,
      ink: 'ink',
      line: 'transparent',
    },
    danger: {
      fill: colors.danger,
      pressed: colors.danger,
      ink: 'onDanger',
      line: colors.danger,
    },
    dangerGhost: {
      fill: 'transparent',
      pressed: colors.dangerSoft,
      ink: 'danger',
      line: 'transparent',
    },
  };
  const { fill, pressed, ink, line } = look[variant];
  const off = disabled || loading;
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: off, busy: loading }}
      disabled={off}
      onPress={onPress}
      style={({ pressed: down }) => ({
        minHeight: size === 'sm' ? 36 : 44,
        paddingHorizontal: size === 'sm' ? space[3] : space[4],
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: line,
        backgroundColor: down ? pressed : fill,
        alignItems: 'center',
        justifyContent: 'center',
        flexDirection: 'row',
        gap: space[2],
        opacity: disabled ? 0.5 : 1,
        ...(grow ? { flex: 1 } : {}),
      })}
    >
      {loading ? (
        <ActivityIndicator size="small" color={colors[ink]} />
      ) : Icon ? (
        <Icon size={18} color={colors[ink]} strokeWidth={1.75} />
      ) : null}
      <Text variant="bodyStrong" color={ink}>
        {children}
      </Text>
    </Pressable>
  );
}

/** A small round button with only an icon; `label` is what a screen reader says. */
export function IconButton({
  icon: Icon,
  label,
  onPress,
  color = 'inkMuted',
  disabled = false,
}: {
  icon: ComponentType<{ size: number; color: string; strokeWidth: number }>;
  label: string;
  onPress: () => void;
  color?: ColorName;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      hitSlop={8}
      onPress={onPress}
      style={({ pressed }) => ({
        width: 36,
        height: 36,
        borderRadius: radius.full,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: pressed ? colors.surfaceSunken : 'transparent',
        opacity: disabled ? 0.4 : 1,
      })}
    >
      <Icon size={20} color={colors[color]} strokeWidth={1.75} />
    </Pressable>
  );
}

export function FieldLabel({ children }: { children: ReactNode }) {
  return <Text color="ink">{children}</Text>;
}

export function TextField({
  label,
  hint,
  error,
  style,
  ...props
}: TextInputProps & { label: string; hint?: string | undefined; error?: string | undefined }) {
  const { colors } = useTheme();
  const [focused, setFocused] = useState(false);
  return (
    <Col gap={space[1]}>
      <FieldLabel>{label}</FieldLabel>
      <TextInput
        accessibilityLabel={label}
        placeholderTextColor={colors.inkMuted}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        {...props}
        style={[
          {
            minHeight: props.multiline ? 88 : 44,
            paddingHorizontal: space[3],
            paddingVertical: props.multiline ? space[2] : 0,
            textAlignVertical: props.multiline ? 'top' : 'center',
            borderRadius: radius.sm,
            borderWidth: focused ? 2 : 1,
            borderColor: error ? colors.danger : focused ? colors.brand : colors.lineStrong,
            backgroundColor: colors.surfaceRaised,
            color: colors.ink,
            fontFamily: faces.regular,
            fontSize: 15,
          },
          style,
        ]}
      />
      {error ? (
        <Text variant="caption" color="danger">
          {error}
        </Text>
      ) : hint ? (
        <Text variant="caption" color="inkMuted">
          {hint}
        </Text>
      ) : null}
    </Col>
  );
}

/**
 * Money typed like a cash register: starts at "0,00" and each digit pushes in from the right,
 * so "2324" reads 23,24. The caret stays at the end, where the digits land.
 */
export function MoneyField({
  label,
  hint,
  error,
  value,
  onValueChange,
  allowNegative = false,
  editable,
}: {
  label: string;
  hint?: string | undefined;
  error?: string | undefined;
  /** Integer cents. */
  value: number;
  onValueChange: (cents: number) => void;
  /** Typing "-" flips the sign (balances). */
  allowNegative?: boolean;
  editable?: boolean | undefined;
}) {
  const [pendingMinus, setPendingMinus] = useState(false);
  const text = formatMoneyInput(value, value < 0 || (value === 0 && pendingMinus));
  return (
    <TextField
      label={label}
      hint={hint}
      error={error}
      value={text}
      editable={editable}
      keyboardType={allowNegative ? 'numbers-and-punctuation' : 'number-pad'}
      selection={{ start: text.length, end: text.length }}
      contextMenuHidden
      style={{
        textAlign: 'right',
        fontVariant: ['tabular-nums'],
        opacity: editable === false ? 0.6 : 1,
      }}
      onChangeText={(next) => {
        const masked = maskMoneyInput(next, allowNegative);
        setPendingMinus(masked.negative);
        onValueChange(masked.cents);
      }}
    />
  );
}

export interface SelectOption {
  value: string;
  label: string;
  indent?: boolean;
  /** A color dot before the label (category color). */
  color?: ColorName;
}

function OptionDot({ color }: { color: ColorName | undefined }) {
  const { colors } = useTheme();
  if (!color) return null;
  return (
    <View
      style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: colors[color] }}
      accessibilityElementsHidden
      importantForAccessibility="no"
    />
  );
}

/** A native-feeling select: the field opens a sheet with the options. */
export function SelectField({
  label,
  value,
  options,
  onChange,
  placeholder,
  error,
  compact = false,
  disabled = false,
}: {
  label: string;
  value: string;
  options: readonly SelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  error?: string | undefined;
  /** Hides the label above the field, for filter bars. */
  compact?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const selected = options.find((option) => option.value === value);
  return (
    <Col gap={space[1]} style={compact ? { flexShrink: 1 } : undefined}>
      {compact ? null : <FieldLabel>{label}</FieldLabel>}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${selected?.label ?? placeholder ?? ''}`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        onPress={() => setOpen(true)}
        style={{
          opacity: disabled ? 0.6 : 1,
          minHeight: compact ? 36 : 44,
          paddingHorizontal: space[3],
          borderRadius: radius.sm,
          borderWidth: 1,
          borderColor: error ? colors.danger : colors.lineStrong,
          backgroundColor: colors.surfaceRaised,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space[2],
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2], flexShrink: 1 }}>
          <OptionDot color={selected?.color} />
          <Text numberOfLines={1} color={selected ? 'ink' : 'inkMuted'} style={{ flexShrink: 1 }}>
            {selected?.label ?? placeholder ?? label}
          </Text>
        </View>
        <ChevronDown size={16} color={colors.inkMuted} strokeWidth={1.75} />
      </Pressable>
      {error ? (
        <Text variant="caption" color="danger">
          {error}
        </Text>
      ) : null}
      <Sheet title={label} open={open} onClose={() => setOpen(false)} scroll={false}>
        <FlatList
          data={options}
          keyExtractor={(option) => option.value}
          keyboardShouldPersistTaps="handled"
          renderItem={({ item }) => (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ selected: item.value === value }}
              onPress={() => {
                onChange(item.value);
                setOpen(false);
              }}
              style={({ pressed }) => ({
                minHeight: 44,
                paddingLeft: item.indent ? space[6] : space[1],
                paddingRight: space[1],
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'space-between',
                backgroundColor: pressed ? colors.surfaceSunken : 'transparent',
              })}
            >
              <View
                style={{ flexDirection: 'row', alignItems: 'center', gap: space[2], flexShrink: 1 }}
              >
                <OptionDot color={item.color} />
                <Text
                  variant={item.indent ? 'body' : 'bodyStrong'}
                  style={{ flexShrink: 1, paddingVertical: space[2] }}
                >
                  {item.label}
                </Text>
              </View>
              {item.value === value ? (
                <Check size={18} color={colors.brand} strokeWidth={1.75} />
              ) : null}
            </Pressable>
          )}
        />
      </Sheet>
    </Col>
  );
}

/**
 * A field that takes several values: opens a sheet with a checklist that stays open while
 * toggling. Nothing checked means no filter, so the field then shows `allLabel`.
 */
export function MultiSelectField({
  label,
  allLabel,
  values,
  options,
  onChange,
}: {
  label: string;
  allLabel: string;
  values: readonly string[];
  options: readonly SelectOption[];
  onChange: (values: string[]) => void;
}) {
  const t = useT();
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const chosen = new Set(values);
  const first = options.find((option) => chosen.has(option.value));
  const summary =
    values.length === 0
      ? allLabel
      : values.length === 1 && first
        ? first.label
        : t('picker.selectedCount', { count: values.length });
  return (
    <Col gap={space[1]}>
      <FieldLabel>{label}</FieldLabel>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${label}: ${summary}`}
        onPress={() => setOpen(true)}
        style={{
          minHeight: 44,
          paddingHorizontal: space[3],
          borderRadius: radius.sm,
          borderWidth: 1,
          borderColor: colors.lineStrong,
          backgroundColor: colors.surfaceRaised,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: space[2],
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space[2], flexShrink: 1 }}>
          {values.length === 1 ? <OptionDot color={first?.color} /> : null}
          <Text numberOfLines={1} style={{ flexShrink: 1 }}>
            {summary}
          </Text>
        </View>
        <ChevronDown size={16} color={colors.inkMuted} strokeWidth={1.75} />
      </Pressable>
      <Sheet
        title={label}
        open={open}
        onClose={() => setOpen(false)}
        scroll={false}
        footer={
          values.length > 0 ? (
            <Button variant="secondary" onPress={() => onChange([])}>
              {t('picker.clearSelection')}
            </Button>
          ) : undefined
        }
      >
        <FlatList
          data={options}
          keyExtractor={(option) => option.value}
          renderItem={({ item }) => {
            const on = chosen.has(item.value);
            return (
              <Pressable
                accessibilityRole="checkbox"
                accessibilityState={{ checked: on }}
                onPress={() =>
                  onChange(
                    on
                      ? values.filter((candidate) => candidate !== item.value)
                      : [...values, item.value],
                  )
                }
                style={({ pressed }) => ({
                  minHeight: 44,
                  paddingLeft: item.indent ? space[6] : space[1],
                  paddingRight: space[1],
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  backgroundColor: pressed ? colors.surfaceSunken : 'transparent',
                })}
              >
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: space[2],
                    flexShrink: 1,
                  }}
                >
                  <OptionDot color={item.color} />
                  <Text
                    variant={item.indent ? 'body' : 'bodyStrong'}
                    style={{ flexShrink: 1, paddingVertical: space[2] }}
                  >
                    {item.label}
                  </Text>
                </View>
                {on ? <Check size={18} color={colors.brand} strokeWidth={1.75} /> : null}
              </Pressable>
            );
          }}
        />
      </Sheet>
    </Col>
  );
}

/** A labelled on/off row. */
export function CheckRow({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint?: string | undefined;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityState={{ checked: value }}
      onPress={() => onChange(!value)}
      style={{ flexDirection: 'row', gap: space[3], alignItems: 'flex-start', minHeight: 32 }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          marginTop: 1,
          borderRadius: radius.sm,
          borderWidth: 1,
          borderColor: value ? colors.brand : colors.lineStrong,
          backgroundColor: value ? colors.brand : colors.surfaceRaised,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {value ? <Check size={16} color={colors.onBrand} strokeWidth={2.5} /> : null}
      </View>
      <Col gap={2} style={{ flex: 1 }}>
        <Text>{label}</Text>
        {hint ? (
          <Text variant="caption" color="inkMuted">
            {hint}
          </Text>
        ) : null}
      </Col>
    </Pressable>
  );
}

export type Tone = 'neutral' | 'positive' | 'warning' | 'danger' | 'brand';

/** A state in words on a tinted ground (never color alone). */
export function StatusPill({ tone = 'neutral', children }: { tone?: Tone; children: ReactNode }) {
  const { colors } = useTheme();
  const look: Record<Tone, { fill: string; ink: ColorName }> = {
    neutral: { fill: colors.surfaceSunken, ink: 'inkMuted' },
    positive: { fill: colors.positiveSoft, ink: 'positive' },
    warning: { fill: colors.warningSoft, ink: 'warning' },
    danger: { fill: colors.dangerSoft, ink: 'danger' },
    brand: { fill: colors.brandSoft, ink: 'brand' },
  };
  return (
    <View
      style={{
        alignSelf: 'flex-start',
        borderRadius: radius.full,
        backgroundColor: look[tone].fill,
        paddingHorizontal: space[2],
        paddingVertical: 2,
      }}
    >
      <Text variant="caption" color={look[tone].ink} upper>
        {children}
      </Text>
    </View>
  );
}

export function Notice({
  tone = 'warning',
  children,
  action,
}: {
  tone?: 'warning' | 'danger' | 'positive' | 'brand';
  children: ReactNode;
  action?: ReactNode;
}) {
  const { colors } = useTheme();
  const look = {
    warning: { fill: colors.warningSoft, ink: 'warning' },
    danger: { fill: colors.dangerSoft, ink: 'danger' },
    positive: { fill: colors.positiveSoft, ink: 'positive' },
    brand: { fill: colors.brandSoft, ink: 'brand' },
  } as const;
  return (
    <View
      accessibilityRole="alert"
      style={{
        backgroundColor: look[tone].fill,
        borderRadius: radius.md,
        padding: space[3],
        gap: space[2],
      }}
    >
      <Text color={look[tone].ink}>{children}</Text>
      {action}
    </View>
  );
}

export function EmptyState({
  title,
  body,
  actions,
  icon,
}: {
  title: string;
  body?: string;
  actions?: ReactNode;
  /** Shown on a brand plate above the title. */
  icon?: ComponentType<{ size: number; color: string; strokeWidth: number }>;
}) {
  return (
    <Card gap={space[3]}>
      {icon ? <IconPlate icon={icon} tone="brand" /> : null}
      <Text variant="heading">{title}</Text>
      {body ? <Text color="inkMuted">{body}</Text> : null}
      {actions ? <Col gap={space[2]}>{actions}</Col> : null}
    </Card>
  );
}

export function Loading() {
  const { colors } = useTheme();
  const t = useT();
  return (
    <View
      accessibilityLabel={t('common.loading')}
      style={{ padding: space[8], alignItems: 'center' }}
    >
      <ActivityIndicator color={colors.brand} />
    </View>
  );
}

/** A screen's load failure, with a way to try again. */
export function ErrorNotice({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const t = useT();
  return (
    <Notice
      tone="danger"
      action={
        onRetry ? (
          <Button variant="secondary" size="sm" onPress={onRetry}>
            {t('mobile.retry')}
          </Button>
        ) : undefined
      }
    >
      {message}
    </Notice>
  );
}

/** A bottom sheet: the phone's replacement for the web's dialogs. */
export function Sheet({
  title,
  open,
  onClose,
  children,
  scroll = true,
  footer,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  scroll?: boolean;
  footer?: ReactNode;
}) {
  const { colors } = useTheme();
  const t = useT();
  const insets = useSafeAreaInsets();
  return (
    <Modal
      visible={open}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={{ flex: 1, justifyContent: 'flex-end' }}
      >
        <Pressable
          accessibilityLabel={t('common.close')}
          onPress={onClose}
          style={{ ...absoluteFill, backgroundColor: 'rgba(0,0,0,0.4)' }}
        />
        <View
          accessibilityViewIsModal
          style={{
            maxHeight: '88%',
            backgroundColor: colors.surfaceRaised,
            borderTopLeftRadius: radius.lg,
            borderTopRightRadius: radius.lg,
            paddingBottom: Math.max(space[4], insets.bottom),
          }}
        >
          <Row
            justify="space-between"
            style={{ paddingHorizontal: space[4], paddingTop: space[4], paddingBottom: space[2] }}
          >
            <Text variant="heading" style={{ flexShrink: 1 }}>
              {title}
            </Text>
            <IconButton icon={X} label={t('common.close')} onPress={onClose} />
          </Row>
          {scroll ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={{
                paddingHorizontal: space[4],
                paddingBottom: space[4],
                gap: space[4],
              }}
            >
              {children}
            </ScrollView>
          ) : (
            <View style={{ paddingHorizontal: space[4], flexShrink: 1 }}>{children}</View>
          )}
          {footer ? <View style={{ paddingHorizontal: space[4] }}>{footer}</View> : null}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const absoluteFill = { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 } as const;

/** A row in a list that opens something. */
export function NavRow({
  icon: Icon,
  label,
  hint,
  trailing,
  onPress,
}: {
  icon?: ComponentType<{ size: number; color: string; strokeWidth: number }>;
  label: string;
  hint?: string | undefined;
  trailing?: ReactNode;
  onPress: () => void;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => ({
        minHeight: 52,
        flexDirection: 'row',
        alignItems: 'center',
        gap: space[3],
        paddingVertical: space[2],
        opacity: pressed ? 0.6 : 1,
      })}
    >
      {Icon ? <Icon size={20} color={colors.inkMuted} strokeWidth={1.75} /> : null}
      <Col gap={2} style={{ flex: 1 }}>
        <Text>{label}</Text>
        {hint ? (
          <Text variant="caption" color="inkMuted">
            {hint}
          </Text>
        ) : null}
      </Col>
      {trailing}
      <ChevronRight size={18} color={colors.inkMuted} strokeWidth={1.75} />
    </Pressable>
  );
}

type IconType = ComponentType<{ size: number; color: string; strokeWidth: number }>;

/** An icon on a round tinted plate: stat tiles, empty states, goals. */
export function IconPlate({
  icon: Icon,
  tone = 'neutral',
  size = 40,
}: {
  icon: IconType;
  tone?: Tone;
  size?: number;
}) {
  const { colors } = useTheme();
  const look: Record<Tone, { fill: string; ink: string }> = {
    neutral: { fill: colors.surfaceSunken, ink: colors.ink },
    positive: { fill: colors.positiveSoft, ink: colors.positive },
    warning: { fill: colors.warningSoft, ink: colors.warning },
    danger: { fill: colors.dangerSoft, ink: colors.danger },
    brand: { fill: colors.brandSoft, ink: colors.brand },
  };
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius.full,
        backgroundColor: look[tone].fill,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Icon size={Math.round(size / 2)} color={look[tone].ink} strokeWidth={1.75} />
    </View>
  );
}

/** One headline figure with its icon plate, as on the web (label, value, optional detail). */
export function StatTile({
  icon,
  tone,
  label,
  value,
  detail,
}: {
  icon: IconType;
  tone: Tone;
  label: string;
  value: ReactNode;
  detail?: string | undefined;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: space[3],
        padding: space[4],
        borderRadius: radius.md,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.surfaceRaised,
      }}
    >
      <IconPlate icon={icon} tone={tone} />
      <Col gap={2} style={{ flex: 1 }}>
        <Text variant="bodyStrong" color="inkMuted">
          {label}
        </Text>
        {value}
        {detail ? (
          <Text variant="caption" color="inkMuted" numberOfLines={2}>
            {detail}
          </Text>
        ) : null}
      </Col>
    </View>
  );
}

/** A label and a value on one line inside a summary card, led by a small icon plate. */
export function StatRow({
  icon,
  tone,
  label,
  value,
}: {
  icon: IconType;
  tone: Tone;
  label: string;
  value: ReactNode;
}) {
  return (
    <Row gap={space[3]}>
      <IconPlate icon={icon} tone={tone} size={32} />
      <Text variant="bodyStrong" color="inkMuted" style={{ flex: 1 }}>
        {label}
      </Text>
      {value}
    </Row>
  );
}

/** Two to four mutually exclusive choices side by side (a radio group). */
export function SegmentedControl<Value extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: Value;
  onChange: (value: Value) => void;
  options: readonly { value: Value; label: string }[];
}) {
  const { colors } = useTheme();
  return (
    <View
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
      style={{
        flexDirection: 'row',
        padding: 3,
        gap: 2,
        borderRadius: radius.sm,
        borderWidth: 1,
        borderColor: colors.lineStrong,
        backgroundColor: colors.surfaceSunken,
      }}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="radio"
            accessibilityState={{ checked: active }}
            onPress={() => onChange(option.value)}
            style={{
              flex: 1,
              minHeight: 34,
              paddingHorizontal: space[2],
              borderRadius: 4,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: active ? colors.surfaceRaised : 'transparent',
            }}
          >
            <Text
              variant={active ? 'bodyStrong' : 'body'}
              color={active ? 'ink' : 'inkMuted'}
              numberOfLines={1}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

/** An on/off setting that applies at once. */
export function Switch({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: boolean;
  onChange: (value: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: value, disabled }}
      disabled={disabled}
      hitSlop={8}
      onPress={() => onChange(!value)}
      style={{
        width: 44,
        height: 26,
        borderRadius: radius.full,
        borderWidth: 1,
        borderColor: value ? colors.brand : colors.lineStrong,
        backgroundColor: value ? colors.brand : colors.surfaceSunken,
        justifyContent: 'center',
        paddingHorizontal: 3,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <View
        style={{
          width: 18,
          height: 18,
          borderRadius: radius.full,
          backgroundColor: value ? colors.onBrand : colors.inkMuted,
          alignSelf: value ? 'flex-end' : 'flex-start',
        }}
      />
    </Pressable>
  );
}

/** A setting on one line: what it is on the left, its switch or control on the right. */
export function SettingRow({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string | undefined;
  children: ReactNode;
}) {
  return (
    <Row gap={space[4]} style={{ minHeight: 44 }}>
      <Col gap={2} style={{ flex: 1 }}>
        <Text variant="bodyStrong">{label}</Text>
        {hint ? (
          <Text variant="caption" color="inkMuted">
            {hint}
          </Text>
        ) : null}
      </Col>
      {children}
    </Row>
  );
}

/** One block of settings: title and why it matters on top, then its controls. */
export function SettingsSection({
  title,
  description,
  children,
}: {
  title: string;
  description?: string | undefined;
  children?: ReactNode;
}) {
  return (
    <Card gap={space[4]}>
      <Col gap={space[1]}>
        <Text variant="heading">{title}</Text>
        {description ? <Text color="inkMuted">{description}</Text> : null}
      </Col>
      {children}
    </Card>
  );
}

/** Initials on a round plate: people and households. */
export function Avatar({ name, size = 36 }: { name: string; size?: number }) {
  const { colors } = useTheme();
  const words = name.trim().split(/\s+/).filter(Boolean);
  const text = (words[0]?.[0] ?? '') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '');
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: radius.full,
        backgroundColor: colors.brandSoft,
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <Text variant="caption" color="brand" upper>
        {text || '?'}
      </Text>
    </View>
  );
}

/** A caption heading above a group of rows ("DINHEIRO", "SEXTA, 6 DE NOVEMBRO"). */
export function SectionLabel({
  children,
  trailing,
}: {
  children: ReactNode;
  trailing?: ReactNode;
}) {
  return (
    <Row justify="space-between" style={{ paddingHorizontal: space[1] }}>
      <Text variant="caption" color="inkMuted" upper>
        {children}
      </Text>
      {trailing}
    </Row>
  );
}

/** Tabs as chips that scroll sideways: settings sections, category kinds. */
export function ChipTabs<Value extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: Value;
  onChange: (value: Value) => void;
  options: readonly { value: Value; label: string }[];
}) {
  const { colors } = useTheme();
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={{ gap: space[2] }}
      accessibilityRole="tablist"
      accessibilityLabel={label}
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <Pressable
            key={option.value}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(option.value)}
            style={{
              minHeight: 36,
              paddingHorizontal: space[3],
              justifyContent: 'center',
              borderRadius: radius.full,
              borderWidth: 1,
              borderColor: active ? colors.ink : colors.lineStrong,
              backgroundColor: active ? colors.ink : colors.surfaceRaised,
            }}
          >
            <Text variant="bodyStrong" color={active ? 'surface' : 'inkMuted'}>
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </ScrollView>
  );
}
