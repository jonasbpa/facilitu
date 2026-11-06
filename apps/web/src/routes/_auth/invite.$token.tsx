import { invitePreviewQueryOptions, meQueryOptions, queryKeys } from '@facilitoo/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, useNavigate } from '@tanstack/react-router';
import { useTranslation } from 'react-i18next';

import { apiClient } from '../../api';
import { Button, Loading, Notice } from '../../components/ui';
import { focusRing } from '../../lib/cx';
import { errorMessage } from '../../lib/errors';

export const Route = createFileRoute('/_auth/invite/$token')({
  component: InvitePage,
});

const linkStyle = `rounded-sm text-link underline underline-offset-4 ${focusRing}`;

function InvitePage() {
  const { t } = useTranslation(['common', 'errors', 'categories']);
  const { token } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const preview = useQuery(invitePreviewQueryOptions(apiClient, token));
  const me = useQuery(meQueryOptions(apiClient));
  const accept = useMutation({
    mutationFn: () => apiClient.acceptInvite(token),
    onSuccess: async (next) => {
      queryClient.setQueryData(queryKeys.me(), next);
      await queryClient.invalidateQueries({ queryKey: queryKeys.finance() });
      await navigate({ to: '/' });
    },
  });

  if (preview.isPending) return <Loading />;
  if (preview.isError) {
    return (
      <>
        <h1 className="text-heading">{t('auth.invite.title')}</h1>
        <Notice tone="danger">{errorMessage(t, preview.error)}</Notice>
      </>
    );
  }
  const invite = preview.data;
  const signedIn = me.isSuccess;
  const sameEmail = me.data?.user.email === invite.email;

  return (
    <>
      <h1 className="text-heading">{t('auth.invite.title')}</h1>
      <p>
        {t('auth.invite.body', {
          inviter: invite.invitedByName,
          workspace: invite.workspaceName,
          role: t(`roles.${invite.role}`),
        })}
      </p>
      {invite.status !== 'PENDING' ? (
        <Notice tone="warning">{t(`auth.invite.status.${invite.status}`)}</Notice>
      ) : signedIn && sameEmail ? (
        <>
          {accept.isError ? <Notice tone="danger">{errorMessage(t, accept.error)}</Notice> : null}
          <Button loading={accept.isPending} onClick={() => accept.mutate()}>
            {t('auth.invite.accept')}
          </Button>
        </>
      ) : signedIn ? (
        <Notice tone="warning">{t('auth.invite.wrongAccount', { email: invite.email })}</Notice>
      ) : (
        <div className="flex flex-col gap-2">
          <Link to="/signup" search={{ invite: token }} className={linkStyle}>
            {t('auth.invite.signup')}
          </Link>
          <Link to="/login" search={{ redirect: `/invite/${token}` }} className={linkStyle}>
            {t('auth.invite.login')}
          </Link>
        </div>
      )}
    </>
  );
}
