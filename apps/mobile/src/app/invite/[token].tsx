import { invitePreviewQueryOptions, meQueryOptions, queryKeys } from '@facilitu/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { router, useLocalSearchParams } from 'expo-router';

import { AuthFrame } from '@/components/auth-frame';
import { HouseholdHeader } from '@/components/photo';
import { Button, LinkText, Loading, Notice, Text } from '@/components/ui';
import { apiClient, useSignedIn } from '@/lib/api';
import { errorMessage, useT } from '@/lib/i18n';

export default function InvitePage() {
  const t = useT();
  const { token } = useLocalSearchParams<{ token: string }>();
  const queryClient = useQueryClient();
  const signedIn = useSignedIn();
  const preview = useQuery(invitePreviewQueryOptions(apiClient, token));
  const me = useQuery({ ...meQueryOptions(apiClient), enabled: signedIn });
  const accept = useMutation({
    mutationFn: () => apiClient.acceptInvite(token),
    onSuccess: async (next) => {
      queryClient.setQueryData(queryKeys.me(), next);
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      router.replace('/');
    },
  });

  if (preview.isPending) {
    return (
      <AuthFrame title={t('auth.invite.title')}>
        <Loading />
      </AuthFrame>
    );
  }
  if (preview.isError) {
    return (
      <AuthFrame title={t('auth.invite.title')}>
        <Notice tone="danger">{errorMessage(t, preview.error)}</Notice>
      </AuthFrame>
    );
  }
  const invite = preview.data;
  const sameEmail = me.data?.user.email === invite.email;

  return (
    <AuthFrame title={t('auth.invite.title')}>
      <HouseholdHeader
        name={invite.workspaceName}
        avatarId={invite.workspaceAvatarId}
        coverId={invite.workspaceCoverId}
      />
      <Text>
        {t('auth.invite.body', {
          inviter: invite.invitedByName,
          workspace: invite.workspaceName,
          role: t(`roles.${invite.role}`),
        })}
      </Text>
      {invite.status !== 'PENDING' ? (
        <Notice tone="warning">{t(`auth.invite.status.${invite.status}`)}</Notice>
      ) : signedIn && sameEmail ? (
        <>
          {accept.isError ? <Notice tone="danger">{errorMessage(t, accept.error)}</Notice> : null}
          <Button loading={accept.isPending} onPress={() => accept.mutate()}>
            {t('auth.invite.accept')}
          </Button>
        </>
      ) : signedIn ? (
        <Notice tone="warning">{t('auth.invite.wrongAccount', { email: invite.email })}</Notice>
      ) : (
        <>
          <LinkText onPress={() => router.push({ pathname: '/signup', params: { invite: token } })}>
            {t('auth.invite.signup')}
          </LinkText>
          <LinkText
            onPress={() =>
              router.push({ pathname: '/login', params: { redirect: `/invite/${token}` } })
            }
          >
            {t('auth.invite.login')}
          </LinkText>
        </>
      )}
    </AuthFrame>
  );
}
