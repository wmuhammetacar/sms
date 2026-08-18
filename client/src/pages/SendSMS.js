import React, { useState, useEffect, useMemo } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';
import { smsMeta } from '../utils/smsMeta';
import { useAuth } from '../context/AuthContext';

function SendSMS() {
  const { setUser } = useAuth();
  const [message, setMessage] = useState('');
  const [senderId, setSenderId] = useState('');
  const [title, setTitle] = useState('');
  // recipients: { phone, fullname } listesi — kişiselleştirme için isim de tutulur
  const [recipients, setRecipients] = useState([]);
  const [recipientInput, setRecipientInput] = useState('');
  const [contacts, setContacts] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [scheduleAt, setScheduleAt] = useState('');

  useEffect(() => {
    // Tüm kişileri tek istekte çeker (en fazla 5000); "Tümünü Seç" bu liste üzerinden çalışır
    API.get('/sms/contacts/select').then((r) => setContacts(r.data)).catch(() => {});
    API.get('/sms/templates').then((r) => setTemplates(r.data)).catch(() => {});
  }, []);

  const meta = useMemo(() => smsMeta(message), [message]);
  const totalCredits = Math.max(1, meta.segments) * recipients.length;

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
    if (!message || recipients.length === 0) {
      toast.error('En az bir alıcı ve mesaj gereklidir');
      return;
    }
    setSending(true);
    setResult(null);
    try {
      // datetime-local değeri (yerel saat) ISO UTC'ye çevrilir; geçmişse backend hemen gönderir
      const scheduledAt = scheduleAt ? new Date(scheduleAt).toISOString() : undefined;
      const res = await API.post('/sms/send', {
        recipients,
        message,
        title: title || undefined,
        senderId: senderId || undefined,
        scheduledAt,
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
      <h2 style={{ fontSize: '22px', fontWeight: 700, marginBottom: '24px' }}>
        SMS Gönder
      </h2>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 320px', gap: '20px' }} className="send-layout">
        <div className="card">
          <form onSubmit={handleSend}>
            <div className="form-group">
              <label className="form-label">Kampanya Başlığı (opsiyonel)</label>
              <input
                className="form-input"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="örn: Ağustos Kampanyası"
              />
            </div>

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
                  <span style={{ color: meta.encoding === 'UCS2' ? 'var(--red, #ef4444)' : 'var(--text-secondary)' }}>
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

            {recipients.length > 0 && (
              <div className="sender-message" style={{ marginBottom: 16 }}>
                Toplam maliyet: <strong>{totalCredits} kredi</strong>{' '}
                ({recipients.length} kişi × {Math.max(1, meta.segments)} SMS)
              </div>
            )}

            <button
              type="submit"
              className={`btn btn-primary btn-block ${sending ? 'btn-loading' : ''}`}
              disabled={sending || recipients.length === 0 || !message}
            >
              {sending ? '⏳ Gönderiliyor...' : scheduleAt ? `⏰ ${recipients.length} Kişiye Zamanla (${totalCredits} kredi)` : `✉️ ${recipients.length} Kişiye Gönder (${totalCredits} kredi)`}
            </button>
          </form>

          {result && (
            <div className={result.totalFailed > 0 ? 'sender-error' : 'sender-message'}>
              {result.message} | Kalan Bakiye: {result.remainingBalance} SMS
            </div>
          )}
        </div>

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
      </div>
    </div>
  );
}

export default SendSMS;
