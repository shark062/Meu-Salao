import { useState } from 'react';
import { ClipboardList } from 'lucide-react';
import {
  downloadMyDocumentPdf, fetchMyDocument, fetchMyDocuments, fetchMyRecord,
  resendMyDocument, type DeliveryChannel, type SalonDocument,
} from '../lib/api';
import { errMsg } from '../lib/format';
import {
  EmptyState, ErrorBox, GlassCard, Loading, Modal, PageTitle, Tabs, useFetch, useToast,
} from '../components/ui';
import {
  DocumentCard, DocumentDetail, RecordTimeline, TechniqueComparison, documentTitle,
} from '../components/records';

type Navigate = (view: string) => void;
type Tab = 'documentos' | 'prontuario';

/** View cliente `documentos`: documentos assinados + prontuário digital. */
export function DocumentsPage({ navigate, initialTab = 'documentos' }: {
  navigate: Navigate; initialTab?: Tab;
}) {
  const [tab, setTab] = useState<Tab>(initialTab);
  const { toast, show } = useToast();
  const [busyId, setBusyId] = useState('');
  const [detail, setDetail] = useState<SalonDocument | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const documents = useFetch(fetchMyDocuments);
  const record = useFetch(fetchMyRecord);

  async function openDetail(doc: SalonDocument) {
    setDetail(doc);
    setDetailLoading(true);
    try {
      setDetail(await fetchMyDocument(doc.id));
    } catch (e) {
      show(`Mostrando o resumo salvo: ${errMsg(e)}`, 'error');
    } finally { setDetailLoading(false); }
  }

  async function download(doc: SalonDocument) {
    setBusyId(String(doc.id));
    try {
      await downloadMyDocumentPdf(doc.id);
      show('PDF baixado. Guarde com carinho!');
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setBusyId(''); }
  }

  async function resend(doc: SalonDocument, channel: DeliveryChannel) {
    setBusyId(String(doc.id));
    try {
      const updated = await resendMyDocument(doc.id, channel);
      show(channel === 'whatsapp'
        ? 'Pedido de envio registrado para o seu WhatsApp.'
        : 'Pedido de envio registrado para o seu e-mail.');
      if (updated && detail && String(detail.id) === String(doc.id)) setDetail(updated);
      documents.reload();
    } catch (e) {
      show(errMsg(e), 'error');
    } finally { setBusyId(''); }
  }

  return (
    <div className="anim-rise max-w-3xl mx-auto">
      <PageTitle title="Meus documentos"
        subtitle="Suas fichas assinadas e o diário completo das suas unhas, sempre à mão." />
      {toast}
      <Tabs label="Documentos ou prontuário" value={tab} onChange={setTab}
        options={[
          { value: 'documentos', label: 'Documentos' },
          { value: 'prontuario', label: 'Prontuário digital' },
        ]} />

      <div className="mt-5">
        {tab === 'documentos' && (
          documents.loading ? <Loading label="Buscando seus documentos…" />
            : documents.error || !documents.data
              ? <ErrorBox message={documents.error || 'Não foi possível carregar seus documentos.'} onRetry={documents.reload} />
              : documents.data.length ? (
                <div className="flex flex-col gap-4">
                  {documents.data.map((doc) => (
                    <DocumentCard key={String(doc.id)} doc={doc}
                      busy={busyId === String(doc.id)}
                      onOpen={(d) => void openDetail(d)}
                      onDownload={(d) => void download(d)}
                      onResend={(d, c) => void resend(d, c)} />
                  ))}
                </div>
              ) : (
                <div>
                  <EmptyState title="Nenhum documento ainda"
                    text="Quando você assinar sua anamnese e finalizar um atendimento, os documentos assinados aparecem aqui para baixar e reenviar quando quiser." />
                  <button type="button" className="btn-gold w-full mt-4" onClick={() => navigate('anamnese')}>
                    <ClipboardList size={19} aria-hidden /> Preencher minha anamnese
                  </button>
                </div>
              )
        )}

        {tab === 'prontuario' && (
          record.loading ? <Loading label="Montando seu prontuário…" />
            : record.error || !record.data
              ? <ErrorBox message={record.error || 'Não foi possível carregar seu prontuário.'} onRetry={record.reload} />
              : (
                <div className="flex flex-col gap-5">
                  <GlassCard className="!p-4 sm:!p-5">
                    <p className="text-sm">
                      <strong className="text-gold">Seu prontuário digital</strong> reúne atendimentos,
                      técnicas aplicadas, produtos, fotos autorizadas, manutenções previstas,
                      documentos e anamneses — em ordem, do mais recente ao mais antigo.
                    </p>
                  </GlassCard>
                  <TechniqueComparison records={record.data.records} />
                  <RecordTimeline record={record.data} />
                </div>
              )
        )}
      </div>

      {detail && (
        <Modal wide title={documentTitle(detail)} onClose={() => setDetail(null)}>
          {detailLoading
            ? <Loading label="Carregando assinaturas e envios…" />
            : (
              <DocumentDetail doc={detail} busy={busyId === String(detail.id)}
                onDownload={(d) => void download(d)}
                onResend={(d, c) => void resend(d, c)} />
            )}
        </Modal>
      )}
    </div>
  );
}
