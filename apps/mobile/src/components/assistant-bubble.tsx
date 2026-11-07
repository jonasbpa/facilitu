import { aiSettingsQueryOptions } from '@facilitu/api-client';
import { hasRole, type Role } from '@facilitu/contracts';
import { useQuery } from '@tanstack/react-query';
import { router, usePathname } from 'expo-router';
import { Sparkles } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { Animated, PanResponder, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { apiClient } from '../lib/api';
import { useT } from '../lib/i18n';
import { readItem, writeItem } from '../lib/storage';
import { useTheme } from '../lib/theme';

const SIZE = 56;
const MARGIN = 12;
/** Movement under this many points is a tap, not a drag. */
const DRAG_SLOP = 8;
/** The default Android header and bottom tab bar, without the system insets. */
const HEADER = 56;
const TAB_BAR = 56;
const POSITION_KEY = 'facilitu.assistant.bubble';
const TAB_ROOTS = new Set(['/', '/transactions', '/cards', '/plan', '/more']);

interface BubblePosition {
  side: 'left' | 'right';
  /** 0 at the top of the free area, 1 at its bottom: survives rotation and other screens. */
  ratio: number;
}

/** Right edge, low, but above the floating "Adicionar lançamento" button. */
const defaultPosition: BubblePosition = { side: 'right', ratio: 0.8 };

function parsePosition(raw: string | null): BubblePosition {
  try {
    const parsed = JSON.parse(raw ?? 'null') as Partial<BubblePosition> | null;
    if (
      parsed &&
      (parsed.side === 'left' || parsed.side === 'right') &&
      typeof parsed.ratio === 'number'
    ) {
      return { side: parsed.side, ratio: Math.min(1, Math.max(0, parsed.ratio)) };
    }
  } catch {
    // A broken value: the default spot.
  }
  return defaultPosition;
}

/**
 * The assistant as a floating bubble over every screen. It can be dragged anywhere and snaps to
 * the nearer side edge; a tap opens the assistant. Viewers, and members of a household without
 * the assistant turned on, get no bubble.
 */
export function AssistantBubble({ role }: { role: Role | null }) {
  const pathname = usePathname();
  const settings = useQuery({
    ...aiSettingsQueryOptions(apiClient),
    enabled: hasRole(role, 'MEMBER'),
  });
  const provider = settings.data?.provider ?? null;
  const usable = hasRole(role, 'MEMBER') && (provider !== null || hasRole(role, 'ADMIN'));
  if (!settings.data || !usable || pathname.startsWith('/assistant')) return null;
  return <Bubble tabs={TAB_ROOTS.has(pathname)} />;
}

function Bubble({ tabs }: { tabs: boolean }) {
  const t = useT();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const [position, setPosition] = useState<BubblePosition>(defaultPosition);

  useEffect(() => {
    let live = true;
    void readItem(POSITION_KEY).then((raw) => {
      if (live) setPosition(parsePosition(raw));
    });
    return () => {
      live = false;
    };
  }, []);

  const min = insets.top + HEADER + MARGIN;
  const max = Math.max(min, height - insets.bottom - (tabs ? TAB_BAR : 0) - MARGIN - SIZE);
  const restX = position.side === 'left' ? MARGIN : width - MARGIN - SIZE;
  const restY = min + position.ratio * (max - min);

  const [pan] = useState(() => new Animated.ValueXY({ x: restX, y: restY }));

  // Settle at the resting spot whenever it changes: new screen, rotation, stored position.
  useEffect(() => {
    Animated.spring(pan, {
      toValue: { x: restX, y: restY },
      useNativeDriver: false,
      bounciness: 4,
    }).start();
  }, [pan, restX, restY]);

  // Rebuilt when the resting spot changes, so the handlers never see a stale one.
  const responder = useMemo(() => {
    const rest = { x: restX, y: restY, min, max, width };
    return PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponder: (_, gesture) => Math.hypot(gesture.dx, gesture.dy) >= DRAG_SLOP,
      onPanResponderGrant: () => {
        pan.stopAnimation();
      },
      onPanResponderMove: (_, gesture) => {
        pan.setValue({
          x: Math.min(rest.width - SIZE, Math.max(0, rest.x + gesture.dx)),
          y: Math.min(rest.max, Math.max(rest.min, rest.y + gesture.dy)),
        });
      },
      onPanResponderRelease: (_, gesture) => {
        if (Math.hypot(gesture.dx, gesture.dy) < DRAG_SLOP) {
          // A tap: back to rest (in case it moved a hair) and open the assistant.
          pan.setValue({ x: rest.x, y: rest.y });
          router.push('/assistant');
          return;
        }
        const x = rest.x + gesture.dx;
        const y = Math.min(rest.max, Math.max(rest.min, rest.y + gesture.dy));
        const next: BubblePosition = {
          side: x + SIZE / 2 < rest.width / 2 ? 'left' : 'right',
          ratio: rest.max > rest.min ? (y - rest.min) / (rest.max - rest.min) : 0,
        };
        // Glide to the edge even when the resting spot comes out the same as before.
        Animated.spring(pan, {
          toValue: {
            x: next.side === 'left' ? MARGIN : rest.width - MARGIN - SIZE,
            y: rest.min + next.ratio * (rest.max - rest.min),
          },
          useNativeDriver: false,
          bounciness: 4,
        }).start();
        setPosition(next);
        void writeItem(POSITION_KEY, JSON.stringify(next));
      },
      onPanResponderTerminate: () => {
        Animated.spring(pan, { toValue: { x: rest.x, y: rest.y }, useNativeDriver: false }).start();
      },
    });
  }, [pan, restX, restY, min, max, width]);

  return (
    <Animated.View
      {...responder.panHandlers}
      accessible
      accessibilityRole="button"
      accessibilityLabel={t('assistant.open')}
      accessibilityHint={t('assistant.bubbleHint')}
      accessibilityActions={[{ name: 'activate' }]}
      onAccessibilityAction={() => router.push('/assistant')}
      style={{
        position: 'absolute',
        left: 0,
        top: 0,
        width: SIZE,
        height: SIZE,
        borderRadius: SIZE / 2,
        backgroundColor: colors.brand,
        alignItems: 'center',
        justifyContent: 'center',
        elevation: 6,
        shadowColor: '#000',
        shadowOpacity: 0.2,
        shadowRadius: 8,
        shadowOffset: { width: 0, height: 4 },
        transform: pan.getTranslateTransform(),
      }}
    >
      <Sparkles size={24} color={colors.onBrand} strokeWidth={1.75} />
    </Animated.View>
  );
}
