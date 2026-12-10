import { useEffect, useState } from 'react';
import { Camera, Sparkles } from 'lucide-react';
import { dismissAvatarPrompt, fetchAvatarPromptDismissed, updateMyAvatar } from '../lib/api';
import { useAuth } from '../lib/auth';
import { firstName } from '../lib/format';
import { Modal, Notice, PhotoInput } from './ui';

/**
 * Passo pós-cadastro / primeiro login sem foto (Fase 8): convite elegante,
 * sem bloquear o uso. Mostra só se a conta não tem foto E o convite nunca
 * foi dispensado — marcador persistente no backend
 * (`avatarPromptDismissedAt`, POST /me/avatar-prompt/dismiss), com espelho
 * em localStorage por userId para não repetir se a dispensa falhar na rede.
 * Só fecha após a API confirmar a foto salva (ou a dispensa).
 */
export function PhotoPrompt() {
  const { user, setUser } = useAuth();
  const [show, setShow] = useState(false);
  const [photo, setPhoto] = useState<string | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const localKey = user ? `meu-salao-foto-convite-dispensado-${user.id}` : '';

  useEffect(() => {
    let cancelled = false;
    setShow(false); setPhoto(null); setError('');
    if (!user || user.avatarUrl) return;
    try {
      if (localStorage.getItem(localKey)) return;
    } catch { /* segue para o marcador do servidor */ }
    fetchAvatarPromptDismissed()
      .then((dismissed) => { if (!cancelled && !dismissed) setShow(true); })
      .catch(() => { /* sem confirmar o marcador, não incomoda */ });
    return () => { cancelled = true; };
  }, [user, localKey]);

  if (!user || !show) return null;

  async function save() {
    if (!photo || busy) return;
    setBusy('save'); setError('');
    try {
      const saved = await updateMyAvatar(photo);
      setUser({ ...user!, avatarUrl: saved });
      setShow(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Não foi possível salvar a foto. Tente novamente.');
    } finally { setBusy(''); }
  }

  async function skip() {
    if (busy) return;
    setBusy('skip'); setError('');
    try { localStorage.setItem(localKey, '1'); } catch { /* marcador do servidor é a fonte */ }
    try {
      await dismissAvatarPrompt();
      setShow(false);
    } catch {
      // Espelho local já gravado: não repete neste aparelho; fecha mesmo assim
      // para não bloquear o uso.
      setShow(false);
    } finally { setBusy(''); }
  }

  return (
    <Modal title="Sua foto de perfil" onClose={() => void skip()}>
      <div className="flex flex-col items-center text-center gap-3">
        <span className="gold-ring rounded-full w-14 h-14 flex items-center justify-center"
          style={{ background: 'linear-gradient(145deg,#292929,#111111)' }} aria-hidden>
          <Camera className="text-gold" size={26} />
        </span>
        <p className="text-muted">
          {firstName(user.name)}, que tal adicionar uma foto? Ela aparece no seu perfil e ajuda
          a equipe a te reconhecer com carinho. Você pode trocar ou remover quando quiser em
          <strong> Meu perfil</strong>.
        </p>
      </div>
      {error && <div className="mt-4"><Notice kind="error">{error}</Notice></div>}
      <div className="mt-5 flex justify-center">
        <PhotoInput name={user.name} src={photo} label="Sua foto" size={112}
          onChange={(dataUrl) => { setPhoto(dataUrl); setError(''); }} />
      </div>
      <div className="flex flex-col-reverse sm:flex-row gap-3 mt-6">
        <button type="button" className="btn-ghost flex-1" disabled={Boolean(busy)} onClick={() => void skip()}>
          {busy === 'skip' ? 'Um instante…' : 'Pular por agora'}
        </button>
        <button type="button" className="btn-gold flex-1" disabled={!photo || Boolean(busy)}
          onClick={() => void save()}>
          <Sparkles size={17} aria-hidden />
          {busy === 'save' ? 'Salvando foto…' : 'Salvar minha foto'}
        </button>
      </div>
    </Modal>
  );
}
