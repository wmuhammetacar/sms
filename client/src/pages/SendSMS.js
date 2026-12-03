import React, { useState, useEffect, useMemo } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import { smsMeta } from '../utils/smsMeta';
import { useAuth } from '../context/AuthContext';
import Icon from '../components/Icon';

function SendSMS() {
  const { setUser } = useAuth();
  const [message, setMessage] = useState('');
  const [senderId, setSenderId] = useState('');
  const [title, setTitle] = useState('');
  const [recipients, setRecipients] = useState([]);
  const [recipientInput, setRecipientInput] = useState('');
  const [contacts, setContacts] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [scheduleAt, setScheduleAt] = useState('');
  const [mode, setMode] = useState('manual');
  const [group, setGroup] = useState('');
  const [groupCounts, setGroupCounts] = useState([]);
  const [varsText, setVarsText] = useState('');

  useEffect(() => {
    API.get('/sms/contacts/select').then((r) => setContacts(r.data)).catch(() => {});
    API.get('/sms/templates').then((r) => setTemplates(r.data)).catch(() => {});
    API.get('/sms/contacts/groups').then((r) => setGroupCounts(r.data)).catch(() => {});
  }, []);

  const meta = useMemo(() => smsMeta(message), [message]);

  const totalRecipients = mode === 'group'
    ? group
      ? (groupCounts.find((g) => g.group_name === group)?.count || 0)
      : groupCounts.reduce((s, g) => s + g.count, 0)
    : recipients.length;
  const totalCredits = Math.max(1, meta.segments) * totalRecipients;

  const addRecipient = (phone, fullname = '') => {
    const cleaned = phone.replace(/[^0-9+]/g, '');
    if (!cleaned || cleaned.length < 7) return;
    if (recipients.some((r) => r.phone === cleaned)) return;
    setRecipients([...recipients, { phone: cleaned, fullname }]);
    setRecipientInput('');
  };

  const removeRecipient = (phone) => {
    setRecipients(recipients.filter((r) => r.phone !== phone));
  };

  const toggleContact = (c) => {
    recipients.some((r) => r.phone === c.phone)
      ? removeRecipient(c.phone)
      : setRecipients([...recipients, { phone: c.phone, fullname: c.fullname || '' }]);
  };

  const handleSend = async (e) => {
    e.preventDefault();
    if (!message || totalRecipients === 0) {
      toast.error('En az bir alıcı ve mesaj gereklidir');
      return;
    }
    setSending(true);
    setResult(null);
    try {
      const scheduledAt = scheduleAt ? new Date(scheduleAt).toISOString() : undefined;
      let vars = undefined;
      if (varsText.trim()) {
        try {
          vars = JSON.parse(varsText);
        } catch (e) {
          toast.error('Dinamik Değişkenler geçerli bir JSON olmalıdır.');
          setSending(false);
          return;
        }
      }
      const res = mode === 'group'
        ? await API.post('/sms/send/group', {
            group: group || undefined,
            message,
            title: title || undefined,
            senderId: senderId || undefined,
            scheduledAt,
            vars,
          })
        : await API.post('/sms/send', {
            recipients,
            message,
            title: title || undefined,
            senderId: senderId || undefined,
            scheduledAt,
            vars,
          });
      setResult(res.data);
      setUser((u) => ({ ...u, balance: res.data.remainingBalance }));
      toast.success(scheduledAt ? 'SMS gönderimi zamanlandı!' : 'SMS gönderimi tamamlandı!');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gönderim başarısız');
    } finally {
      setSending(false);
    }
  };

  const toggleAllContacts = () => {
    if (recipients.length >= contacts.length && contacts.length > 0) {
      setRecipients([]);
    } else {
      setRecipients(contacts.map((c) => ({ phone: c.phone, fullname: c.fullname || '' })));
    }
  };

  const insertVariable = (v) => setMessage((m) => m + v);

  const groupedContacts = contacts.reduce((groups, contact) => {
    const key = contact.group_name || 'Genel';
    if (!groups[key]) groups[key] = [];
    groups[key].push(contact);
    return groups;
  }, {});

  const selectedPhones = new Set(recipients.map((r) => r.phone));

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">SMS Gönder</h2>
          <p className="page-sub">Mesajınızı yazın, alıcıları seçin ve gönderin. {`{ad}`}, {`{adsoyad}`}, {`{telefon}`} etiketleri anında kişi adıyla doldurulur.</p>
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 320px', gap: '20px' }} className="send-layout">
        <div className="card">
          <form onSubmit={handleSend}>
            <div className="form-group">
              <label className="form-label">Gönderim Modu</label>
              <select
                className="form-select"
                value={mode}
                onChange={(e) => setMode(e.target.value)}
              >
                <option value="manual">Numara listesi / rehberden seçim</option>
                <option value="group">Rehber grubuna toplu gönder</option>
              </select>
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                {mode === 'group'
                  ? 'Hedef kişiler sunucuda rehberden çekilir; opt-out ve geçersiz numaralar otomatik elenir. Yüz binlerce kişilik listeler için idealdir.'
                  : 'Alıcıları tek tek girebilir veya sağdaki rehberden işaretleyebilirsiniz.'}
              </span>
            </div>

            <div className="form-group">
              <label className="form-label">Kampanya Başlığı (opsiyonel)</label>
              <input
                className="form-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="örn: Kara Cuma %50 İndirim"
              />
            </div>

            {mode === 'group' && (
              <div className="form-group">
                <label className="form-label">Hedef Grup</label>
                <select
                  className="form-select"
                  value={group}
                  onChange={(e) => setGroup(e.target.value)}
                >
                  <option value="">Tüm rehber ({groupCounts.reduce((s, g) => s + g.count, 0)} kişi)</option>
                  {groupCounts.map((g) => (
                    <option key={g.group_name} value={g.group_name}>
                      {g.group_name} ({g.count} kişi)
                    </option>
                  ))}
                </select>
                <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                  Seçili hedef: <strong>{totalRecipients.toLocaleString('tr-TR')} kişi</strong>
                </span>
              </div>
            )}

            <div className="form-group">
              <label className="form-label">Mesaj</label>
              <textarea
                className="form-textarea"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="SMS mesajınızı yazın... Kişiselleştirme için {ad} kullanabilirsiniz."
                rows={4}
                required
              />
              <div className="char-count" style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <span>
                  {meta.length} karakter · <strong>{Math.max(1, meta.segments)} SMS</strong> ·{' '}
                  <span className={meta.encoding === 'UCS2' ? 'text-danger' : 'text-secondary'}>
                    {meta.encoding === 'UCS2' ? 'Türkçe/Unicode (70 kar/SMS)' : 'GSM (160 kar/SMS)'}
                  </span>
                </span>
                <span>Bu mesaj için {Math.max(1, meta.segments)} kredi/kişi</span>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Kişiselleştirme</label>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {['{ad}', '{adsoyad}', '{telefon}'].map((v) => (
                  <button key={v} type="button" className="btn btn-sm btn-secondary" onClick={() => insertVariable(v)}>
                    {v}
                  </button>
                ))}
                <span style={{ fontSize: 12, color: 'var(--text-secondary)', alignSelf: 'center' }}>
                  Alıcının rehberdeki adıyla otomatik doldurulur
                </span>
              </div>
            </div>

            <div className="form-group">
              <label className="form-label">Dinamik Değişkenler (JSON - opsiyonel)</label>
              <textarea
                className="form-textarea"
                value={varsText}
                onChange={(e) => setVarsText(e.target.value)}
                placeholder='örn: {"bonus_kodu": "FREESPIN100"}'
                rows={2}
              />
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Buraya girdiğiniz anahtarları mesajınızda {'{anahtar}'} şeklinde kullanabilirsiniz.
              </span>
            </div>

            {templates.length > 0 && (
              <div className="form-group">
                <label className="form-label">Şablondan Yükle</label>
                <select
                  className="form-select"
                  value=""
                  onChange={(e) => {
                    if (e.target.value) {
                      const tpl = templates.find((t) => t.id === parseInt(e.target.value));
                      if (tpl) setMessage(tpl.content);
                    }
                  }}
                >
                  <option value="">Şablon seçin...</option>
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>{t.title}</option>
                  ))}
                </select>
              </div>
            )}

            <div className="form-group">
              <label className="form-label">Gönderici İsmi (opsiyonel)</label>
              <input
                className="form-input"
                value={senderId}
                onChange={(e) => setSenderId(e.target.value)}
                placeholder="örn: Firmam"
                maxLength={11}
              />
            </div>

            <div className="form-group">
              <label className="form-label">Zamanla (opsiyonel)</label>
              <input
                className="form-input"
                type="datetime-local"
                value={scheduleAt}
                onChange={(e) => setScheduleAt(e.target.value)}
              />
              <span style={{ fontSize: 12, color: 'var(--text-secondary)' }}>
                Boş bırakılırsa hemen gönderilir. Geçmiş bir tarih seçilirse hemen gönderilir.
              </span>
            </div>

            {scheduleAt && (
              <div className="sender-message" style={{ marginBottom: 16 }}>
                ⏰ Gönderim zamanı: <strong>{new Date(scheduleAt).toLocaleString('tr-TR')}</strong>
              </div>
            )}

            {mode === 'manual' && (
              <div className="form-group">
                <label className="form-label">Alıcı Numaraları ({recipients.length})</label>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <input
                    className="form-input"
                    value={recipientInput}
                    onChange={(e) => setRecipientInput(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addRecipient(recipientInput))}
                    placeholder="+905XXXXXXXXX"
                    style={{ flex: 1 }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => addRecipient(recipientInput)}
                  >
                    Ekle
                  </button>
                </div>
                <div className="recipients-area">
                  {recipients.map((r) => (
                    <span key={r.phone} className="recipient-tag">
                      {r.fullname ? `${r.fullname} · ${r.phone}` : r.phone}
                      <button type="button" onClick={() => removeRecipient(r.phone)}>×</button>
                    </span>
                  ))}
                </div>
              </div>
            )}

            {totalRecipients > 0 && (
              <div className="sender-message" style={{ marginBottom: 16 }}>
                Toplam maliyet: <strong>{totalCredits.toLocaleString('tr-TR')} kredi</strong>{' '}
                ({totalRecipients.toLocaleString('tr-TR')} kişi × {Math.max(1, meta.segments)} SMS)
              </div>
            )}

            <button
              type="submit"
              className={`btn btn-primary btn-block ${sending ? 'btn-loading' : ''}`}
              disabled={sending || totalRecipients === 0 || !message}
            >
              {sending ? '⏳ Gönderiliyor...' : scheduleAt ? `⏰ ${totalRecipients.toLocaleString('tr-TR')} Kişiye Zamanla (${totalCredits.toLocaleString('tr-TR')} kredi)` : `✉️ ${totalRecipients.toLocaleString('tr-TR')} Kişiye Gönder (${totalCredits.toLocaleString('tr-TR')} kredi)`}
            </button>
          </form>

          {result && (
            <div style={{ marginTop: 16 }}>
              <div className="sender-message">
                {result.message}
              </div>
              {result.totalQueued !== undefined && (
                <div className="sender-message" style={{ marginTop: 8 }}>
                  Kuyruğa alınan: <strong>{result.totalQueued.toLocaleString('tr-TR')}</strong> · Opt-out: {result.blockedCount} · Geçersiz: {result.invalidSkipped} · Kalan bakiye: {result.remainingBalance?.toLocaleString('tr-TR')}
                </div>
              )}
            </div>
          )}
        </div>

        {mode === 'manual' && (
          <div>
            <div className="card">
              <div className="card-header">
                <h3 className="card-title">Rehber</h3>
                {contacts.length > 0 && (
                  <button className="btn btn-sm btn-secondary" onClick={toggleAllContacts}>
                    {recipients.length >= contacts.length ? 'Tümünü Kaldır' : 'Tümünü Seç'}
                  </button>
                )}
              </div>
              {Object.keys(groupedContacts).length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state-icon"><Icon name="contacts" /></div>
                  <p>Henüz kişi eklenmemiş</p>
                </div>
              ) : (
                Object.entries(groupedContacts).map(([group, groupContacts]) => (
                  <div key={group} className="group-contacts">
                    <div className="group-contacts-title">
                      <span className="group-tag">{group}</span>
                      <span style={{fontSize: 12, color: 'var(--text-secondary)'}}>
                        ({groupContacts.length})
                      </span>
                    </div>
                    {groupContacts.map((c) => (
                      <div
                        key={c.id}
                        style={{
                          display: 'flex', alignItems: 'center', gap: 8,
                          padding: '8px 0', cursor: 'pointer',
                          borderBottom: '1px solid var(--border)',
                          color: selectedPhones.has(c.phone) ? 'var(--accent)' : 'inherit'
                        }}
                        onClick={() => toggleContact(c)}
                      >
                        <input
                          type="checkbox"
                          checked={selectedPhones.has(c.phone)}
                          onChange={() => {}}
                          style={{ accentColor: 'var(--accent)' }}
                        />
                        <div>
                          <strong>{c.fullname || c.phone}</strong>
                          <div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{c.phone}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                ))
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

export default SendSMS;