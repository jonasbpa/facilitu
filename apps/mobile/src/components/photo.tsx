import { imageSizes } from '@facilitu/contracts';
import { radius, space } from '@facilitu/tokens';
import { File } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Camera, Trash2 } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { Image, type StyleProp, View, type ViewStyle } from 'react-native';

import { Button, Row, Text } from '@/components/ui';
import { apiClient } from '@/lib/api';
import { useT } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';

function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  return (words[0]?.[0] ?? '') + (words.length > 1 ? (words.at(-1)?.[0] ?? '') : '') || '?';
}

/** A person or household on a round plate: their photo when there is one, else initials. */
export function PhotoAvatar({
  name,
  imageId,
  size = 36,
  ring = false,
  style,
}: {
  name: string;
  imageId: string | null;
  size?: number;
  /** A border in the surface color, for an avatar that overlaps a banner. */
  ring?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors } = useTheme();
  const [failed, setFailed] = useState<string | null>(null);
  const uri = imageId && failed !== imageId ? apiClient.imageUrl(imageId) : null;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width: size,
          height: size,
          borderRadius: radius.full,
          backgroundColor: colors.brandSoft,
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        },
        ring ? { borderWidth: 3, borderColor: colors.surfaceRaised } : null,
        style,
      ]}
    >
      {uri ? (
        <Image
          source={{ uri }}
          style={{ width: '100%', height: '100%' }}
          onError={() => setFailed(imageId)}
        />
      ) : (
        <Text variant={size >= 56 ? 'heading' : 'caption'} color="brand" upper>
          {initials(name)}
        </Text>
      )}
    </View>
  );
}

/** The household's wide banner; a quiet brand plate until it has a photo. */
export function Cover({
  imageId,
  style,
  children,
}: {
  imageId: string | null;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const { colors } = useTheme();
  const uri = apiClient.imageUrl(imageId);
  return (
    <View style={[{ backgroundColor: colors.brandSoft, overflow: 'hidden' }, style]}>
      {uri ? (
        <Image
          source={{ uri }}
          resizeMode="cover"
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        />
      ) : null}
      {children}
    </View>
  );
}

/** Banner, photo and name, as the home page and Settings show a household. */
export function HouseholdHeader({
  name,
  avatarId,
  coverId,
}: {
  name: string;
  avatarId: string | null;
  coverId: string | null;
}) {
  const { colors } = useTheme();
  return (
    <View
      style={{
        borderRadius: radius.lg,
        borderWidth: 1,
        borderColor: colors.line,
        backgroundColor: colors.surfaceRaised,
        overflow: 'hidden',
      }}
    >
      <Cover imageId={coverId} style={{ aspectRatio: 3 }} />
      <Row gap={space[3]} style={{ paddingHorizontal: space[4], paddingBottom: space[3] }}>
        <PhotoAvatar name={name} imageId={avatarId} size={72} ring style={{ marginTop: -36 }} />
        <Text variant="heading" numberOfLines={1} style={{ flex: 1, alignSelf: 'flex-end' }}>
          {name}
        </Text>
      </Row>
    </View>
  );
}

export interface PickedPhoto {
  file: Blob;
  name: string;
}

/**
 * Opens the gallery with the system cropper already in the photo's final shape, so what the
 * person frames is what everyone sees.
 */
async function pickPhoto(shape: 'avatar' | 'cover'): Promise<PickedPhoto | null> {
  const size = imageSizes[shape];
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    allowsEditing: true,
    aspect: [size.width / size.height, 1],
    quality: 0.9,
  });
  const asset = result.canceled ? null : result.assets[0];
  if (!asset) return null;
  // Expo's File implements Blob, and its FormData reads the bytes from it.
  return {
    file: asset.file ?? new File(asset.uri),
    name: asset.fileName ?? (shape === 'avatar' ? 'foto.jpg' : 'capa.jpg'),
  };
}

/** "Change photo" and "Remove" for one photo slot. */
export function PhotoActions({
  shape,
  hasPhoto,
  pending,
  onPick,
  onRemove,
}: {
  shape: 'avatar' | 'cover';
  hasPhoto: boolean;
  pending: boolean;
  onPick: (photo: PickedPhoto) => void;
  onRemove: () => void;
}) {
  const t = useT();
  return (
    <Row gap={space[2]} style={{ flexWrap: 'wrap' }}>
      <Button
        variant="secondary"
        size="sm"
        icon={Camera}
        loading={pending}
        onPress={() =>
          void pickPhoto(shape).then((photo) => {
            if (photo) onPick(photo);
          })
        }
      >
        {hasPhoto ? t('photos.change') : t('photos.add')}
      </Button>
      {hasPhoto ? (
        <Button variant="dangerGhost" size="sm" icon={Trash2} disabled={pending} onPress={onRemove}>
          {t('photos.remove')}
        </Button>
      ) : null}
    </Row>
  );
}
