import { imageMimeTypes } from '@facilitu/contracts';
import { Camera, Trash2 } from 'lucide-react';
import { type ReactNode, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../api';
import { cx } from '../lib/cx';
import { Button } from './ui';

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const first = words[0]?.[0] ?? '';
  const last = words.length > 1 ? (words.at(-1)?.[0] ?? '') : '';
  return first + last || '?';
}

const avatarSizes = {
  xs: 'size-6 text-[11px]',
  md: 'size-9 text-caption',
  lg: 'size-16 text-heading',
  xl: 'size-20 text-heading',
} as const;

const avatarTones = {
  brand: 'bg-brand text-on-brand',
  soft: 'bg-brand-soft text-brand',
  neutral: 'bg-surface-raised text-ink',
} as const;

/**
 * A person or household on a round plate: their photo when there is one, else their initials.
 * Decorative: the name is always written next to it.
 */
export function Avatar({
  name,
  imageId = null,
  size = 'md',
  tone = 'soft',
  className,
}: {
  name: string;
  imageId?: string | null;
  size?: keyof typeof avatarSizes;
  tone?: keyof typeof avatarTones;
  className?: string;
}) {
  const [failed, setFailed] = useState<string | null>(null);
  const src = imageId && failed !== imageId ? apiClient.imageUrl(imageId) : null;
  return (
    <span
      aria-hidden
      className={cx(
        'flex shrink-0 items-center justify-center overflow-hidden rounded-full leading-none font-semibold uppercase',
        avatarSizes[size],
        avatarTones[tone],
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          onError={() => setFailed(imageId)}
        />
      ) : (
        initials(name)
      )}
    </span>
  );
}

/**
 * The household's wide banner. Without a photo it falls back to a quiet brand wash, so the
 * layout does not jump when one is added.
 */
export function Cover({
  imageId,
  className,
  children,
}: {
  imageId: string | null;
  className?: string;
  children?: ReactNode;
}) {
  const src = apiClient.imageUrl(imageId);
  return (
    <div
      className={cx(
        'relative overflow-hidden bg-linear-to-br from-brand-soft via-surface-sunken to-brand-soft',
        className,
      )}
    >
      {src ? <img src={src} alt="" className="absolute inset-0 size-full object-cover" /> : null}
      {children}
    </div>
  );
}

/** "Change photo" and "Remove" for one photo slot; the file dialog accepts images only. */
export function PhotoActions({
  hasPhoto,
  pending,
  onPick,
  onRemove,
  changeLabel,
}: {
  hasPhoto: boolean;
  pending: boolean;
  onPick: (file: File) => void;
  onRemove: () => void;
  changeLabel?: string;
}) {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        ref={input}
        type="file"
        accept={imageMimeTypes.join(',')}
        className="hidden"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Reset so picking the same file again still fires.
          event.target.value = '';
          if (file) onPick(file);
        }}
      />
      <Button
        variant="secondary"
        size="sm"
        loading={pending}
        icon={<Camera aria-hidden className="size-4" />}
        onClick={() => input.current?.click()}
      >
        {changeLabel ?? (hasPhoto ? t('photos.change') : t('photos.add'))}
      </Button>
      {hasPhoto ? (
        <Button
          variant="dangerGhost"
          size="sm"
          disabled={pending}
          icon={<Trash2 aria-hidden className="size-4" />}
          onClick={onRemove}
        >
          {t('photos.remove')}
        </Button>
      ) : null}
    </div>
  );
}
