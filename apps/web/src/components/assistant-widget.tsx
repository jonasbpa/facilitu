import { aiSettingsQueryOptions } from '@facilitu/api-client';
import { type AiProvider, hasRole, type Role } from '@facilitu/contracts';
import { useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { History, Maximize2, Plus, Sparkles, X } from 'lucide-react';
import {
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { useAssistantState } from '../lib/assistant-state';
import { buttonClass } from '../lib/controls';
import { cx, focusRing } from '../lib/cx';
import { useIsPhone } from '../lib/use-phone';
import { AssistantChat, AssistantConversations } from './assistant-chat';
import { IconButton } from './ui';

/**
 * The assistant as a floating bubble on every screen. On a computer it opens a chat panel in the
 * bottom-right corner; on a phone the bubble can be dragged to either edge and opens the
 * full-screen assistant, as in the Android app.
 */
export function AssistantWidget({ role, pathname }: { role: Role | null; pathname: string }) {
  const phone = useIsPhone();
  const settings = useQuery({
    ...aiSettingsQueryOptions(apiClient),
    enabled: hasRole(role, 'MEMBER'),
  });
  const provider = settings.data?.provider ?? null;
  // Viewers cannot ask, and a member cannot turn it on: neither gets a bubble that leads nowhere.
  const usable = hasRole(role, 'MEMBER') && (provider !== null || hasRole(role, 'ADMIN'));
  if (!settings.data || !usable || pathname.startsWith('/assistant')) return null;
  return phone ? <DraggableBubble pathname={pathname} /> : <DesktopWidget provider={provider} />;
}

const bubbleClass = cx(
  'flex size-14 items-center justify-center rounded-full bg-brand text-on-brand shadow-lg',
  'transition-transform hover:bg-brand-hover active:scale-95',
  focusRing,
);

function DesktopWidget({ provider }: { provider: AiProvider | null }) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { conversationId, setConversationId } = useAssistantState();
  const [open, setOpen] = useState(false);
  /** Mounted on first open and kept, so an answer keeps coming while the panel is closed. */
  const [mounted, setMounted] = useState(false);
  const [history, setHistory] = useState(false);
  const [sending, setSending] = useState(false);
  const bubble = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setOpen(false);
      bubble.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);

  function toggle() {
    setMounted(true);
    setOpen((current) => !current);
  }

  return (
    <>
      {mounted ? (
        <section
          id="assistant-panel"
          role="dialog"
          aria-label={t('assistant.title')}
          hidden={!open}
          className="fixed right-6 bottom-24 z-40 flex h-[min(40rem,calc(var(--app-height)-8rem))] w-[min(26rem,calc(100vw-3rem))] flex-col overflow-hidden rounded-lg border border-line bg-surface-raised shadow-xl"
        >
          <header className="flex items-center gap-1 border-b border-line py-2 pr-2 pl-4">
            <Sparkles aria-hidden className="size-4 text-brand" strokeWidth={1.75} />
            <h2 className="min-w-0 flex-1 truncate text-body-strong text-ink">
              {t('assistant.title')}
            </h2>
            {provider ? (
              <>
                <IconButton
                  size="sm"
                  label={history ? t('assistant.back') : t('assistant.conversations')}
                  aria-pressed={history}
                  onClick={() => setHistory((current) => !current)}
                >
                  <History aria-hidden className="size-[18px]" strokeWidth={1.75} />
                </IconButton>
                <IconButton
                  size="sm"
                  label={t('assistant.new')}
                  disabled={sending}
                  onClick={() => {
                    setConversationId(null);
                    setHistory(false);
                  }}
                >
                  <Plus aria-hidden className="size-[18px]" strokeWidth={1.75} />
                </IconButton>
              </>
            ) : null}
            {/* Leaving mid-answer would cut it off: the full page opens a new chat view. */}
            {sending ? null : (
              <Link
                to="/assistant"
                aria-label={t('assistant.expand')}
                title={t('assistant.expand')}
                onClick={() => setOpen(false)}
                className={cx(
                  'inline-flex size-9 items-center justify-center rounded-md text-ink-muted hover:bg-surface-sunken hover:text-ink',
                  focusRing,
                )}
              >
                <Maximize2 aria-hidden className="size-[18px]" strokeWidth={1.75} />
              </Link>
            )}
            <IconButton
              size="sm"
              label={t('assistant.close')}
              onClick={() => {
                setOpen(false);
                bubble.current?.focus();
              }}
            >
              <X aria-hidden className="size-[18px]" strokeWidth={1.75} />
            </IconButton>
          </header>
          {provider ? (
            <>
              {history ? (
                <AssistantConversations
                  selected={conversationId}
                  onSelect={(id) => {
                    setConversationId(id);
                    setHistory(false);
                  }}
                  className="min-h-0 flex-1 overflow-y-auto p-4"
                />
              ) : null}
              <div hidden={history} className="flex min-h-0 flex-1 flex-col">
                <AssistantChat
                  layout="panel"
                  conversationId={conversationId}
                  provider={t(`settings.ai.providers.${provider}`)}
                  onConversation={setConversationId}
                  onSendingChange={setSending}
                />
              </div>
            </>
          ) : (
            <div className="flex flex-1 flex-col items-start gap-3 p-4">
              <p className="text-heading">{t('assistant.off')}</p>
              <p className="text-ink-muted">{t('assistant.offBody')}</p>
              <Link
                to="/settings"
                search={{ section: 'assistant' }}
                onClick={() => setOpen(false)}
                className={buttonClass('primary')}
              >
                {t('assistant.turnOn')}
              </Link>
            </div>
          )}
        </section>
      ) : null}
      <button
        ref={bubble}
        type="button"
        aria-label={open ? t('assistant.close') : t('assistant.open')}
        title={open ? t('assistant.close') : t('assistant.open')}
        aria-expanded={open}
        aria-controls={mounted ? 'assistant-panel' : undefined}
        onClick={toggle}
        className={cx(bubbleClass, 'fixed right-6 bottom-6 z-40')}
      >
        {open ? (
          <X aria-hidden className="size-6" strokeWidth={1.75} />
        ) : (
          <Sparkles aria-hidden className="size-6" strokeWidth={1.75} />
        )}
      </button>
    </>
  );
}

/* ------------------------------------------ Phone bubble ------------------------------------ */

const SIZE = 56;
const MARGIN = 12;
/** Movement under this many pixels is a tap, not a drag. */
const DRAG_SLOP = 8;
const POSITION_KEY = 'facilitu.assistant.bubble';

interface BubblePosition {
  side: 'left' | 'right';
  /** 0 at the top of the free area, 1 at its bottom: survives rotation and other screen sizes. */
  ratio: number;
}

/** Right edge, low, but above the floating "Adicionar lançamento" button. */
const defaultPosition: BubblePosition = { side: 'right', ratio: 0.8 };

function readPosition(): BubblePosition {
  try {
    const parsed = JSON.parse(localStorage.getItem(POSITION_KEY) ?? 'null') as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      'side' in parsed &&
      'ratio' in parsed &&
      (parsed.side === 'left' || parsed.side === 'right') &&
      typeof parsed.ratio === 'number'
    ) {
      return { side: parsed.side, ratio: Math.min(1, Math.max(0, parsed.ratio)) };
    }
  } catch {
    // Blocked or broken storage: the default spot.
  }
  return defaultPosition;
}

function savePosition(position: BubblePosition) {
  try {
    localStorage.setItem(POSITION_KEY, JSON.stringify(position));
  } catch {
    // Not remembered: the bubble still stays put for this visit.
  }
}

function subscribeResize(onChange: () => void) {
  window.addEventListener('resize', onChange);
  return () => window.removeEventListener('resize', onChange);
}

/** Viewport size as one string so the snapshot stays stable between renders. */
function useViewport(): { width: number; height: number } {
  const key = useSyncExternalStore(
    subscribeResize,
    () => `${window.innerWidth}x${window.innerHeight}`,
    () => '0x0',
  );
  const [width = 0, height = 0] = key.split('x').map(Number);
  return { width, height };
}

/** The band the bubble may sit in: below the top bar, above the tab bar or the screen's bottom. */
function verticalBounds(height: number): { min: number; max: number } {
  const top = document.querySelector('[data-mobile-topbar]')?.getBoundingClientRect().bottom ?? 0;
  const bottom =
    document.querySelector('[data-mobile-tabbar]')?.getBoundingClientRect().top ?? height;
  const min = top + MARGIN;
  return { min, max: Math.max(min, bottom - MARGIN - SIZE) };
}

function DraggableBubble({ pathname }: { pathname: string }) {
  const { t } = useTranslation('common');
  const navigate = useNavigate();
  const { width, height } = useViewport();
  const [position, setPosition] = useState(readPosition);
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null);
  const start = useRef<{ pointerX: number; pointerY: number; x: number; y: number } | null>(null);
  const moved = useRef(false);

  const [bounds, setBounds] = useState({ min: 0, max: Math.max(0, height - MARGIN - SIZE) });
  // The bars come and go with the screen (inner screens have no tab bar): measure after paint.
  useLayoutEffect(() => {
    // Measuring the DOM is what a layout effect is for; it runs before the browser paints.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setBounds(verticalBounds(height));
  }, [pathname, height]);
  const restingX = position.side === 'left' ? MARGIN : width - MARGIN - SIZE;
  const restingY = bounds.min + position.ratio * (bounds.max - bounds.min);
  const x = drag?.x ?? restingX;
  const y = drag?.y ?? restingY;

  function onPointerDown(event: ReactPointerEvent<HTMLButtonElement>) {
    if (event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    start.current = { pointerX: event.clientX, pointerY: event.clientY, x, y };
    moved.current = false;
  }

  function onPointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const origin = start.current;
    if (!origin) return;
    const dx = event.clientX - origin.pointerX;
    const dy = event.clientY - origin.pointerY;
    if (!moved.current && Math.hypot(dx, dy) < DRAG_SLOP) return;
    moved.current = true;
    setDrag({
      x: Math.min(width - SIZE, Math.max(0, origin.x + dx)),
      y: Math.min(bounds.max, Math.max(bounds.min, origin.y + dy)),
    });
  }

  function onPointerUp() {
    start.current = null;
    if (!drag) return;
    // Snap to the nearer edge, like a chat head.
    const next: BubblePosition = {
      side: drag.x + SIZE / 2 < width / 2 ? 'left' : 'right',
      ratio: bounds.max > bounds.min ? (drag.y - bounds.min) / (bounds.max - bounds.min) : 0,
    };
    setDrag(null);
    setPosition(next);
    savePosition(next);
  }

  return (
    <button
      type="button"
      aria-label={t('assistant.open')}
      title={t('assistant.bubbleHint')}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onClick={(event) => {
        // The click that ends a drag does not open the chat.
        if (moved.current) {
          event.preventDefault();
          moved.current = false;
          return;
        }
        void navigate({ to: '/assistant' });
      }}
      style={{ transform: `translate3d(${x}px, ${y}px, 0)` }}
      className={cx(
        bubbleClass,
        'fixed top-0 left-0 z-40 touch-none select-none',
        drag ? 'scale-105 transition-none' : 'transition-transform duration-200 ease-out',
      )}
    >
      <Sparkles aria-hidden className="size-6" strokeWidth={1.75} />
    </button>
  );
}
