import type { Translate } from '@/i18n';
import { confirm } from '@/lib/confirm';
import { errorMessage } from '@/lib/errors';
import { notify } from '@/lib/notify';
import type { Organization } from '@/types';

// Textos del confirm antes de unirse a un club. Si el club es para mayores de
// 18 (organization.adults_only) la pregunta pasa a ser la edad, al estilo de
// las webs de bebidas: "No" cierra sin unir. Es una declaracion, no una
// verificacion: no guardamos fecha de nacimiento.
export function joinPrompt(t: Translate, name: string, adultsOnly?: boolean | null) {
  return adultsOnly
    ? {
        title: t('join.adultsTitle'),
        body: t('join.adultsBody', { name }),
        cancel: t('join.adultsNo'),
        action: t('join.adultsYes'),
      }
    : {
        title: t('join.confirmTitle', { name }),
        body: t('join.confirmBody', { name }),
        cancel: t('common.cancel'),
        action: t('join.action'),
      };
}

// Confirm + alta + aviso del resultado. Lo usan Explorar y el mapa; `onBusy`
// prende y apaga el spinner del boton que lo disparo.
export async function confirmJoin(
  t: Translate,
  org: Pick<Organization, 'id' | 'name' | 'adults_only'>,
  join: (id: string) => Promise<{ error: unknown }>,
  onBusy: (busy: boolean) => void = () => {},
) {
  const prompt = joinPrompt(t, org.name, org.adults_only);
  const ok = await confirm({
    title: prompt.title,
    message: prompt.body,
    confirmText: prompt.action,
    cancelText: prompt.cancel,
  });
  if (!ok) return;

  onBusy(true);
  // Un throw de red cae en el mismo aviso de error que un { error }.
  const { error } = await join(org.id).catch((e: unknown) => ({ error: e }));
  onBusy(false);
  if (error) {
    notify.error(t('common.error'), { description: errorMessage(t, error) });
  } else {
    notify.success(t('join.successTitle'), {
      description: t('join.successBody', { name: org.name }),
    });
  }
}
