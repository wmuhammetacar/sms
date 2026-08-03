import React, { useState, useEffect } from 'react';
import API from '../utils/api';
import toast from 'react-hot-toast';

function SendSMS() {
  const [message, setMessage] = useState('');
  const [senderId, setSenderId] = useState('');
  const [recipients, setRecipients] = useState([]);
  const [recipientInput, setRecipientInput] = useState('');
  const [contacts, setContacts] = useState([]);
  const [templates, setTemplates] = useState([]);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);

  useEffect(() => {
    API.get('/sms/contacts').then((r) => setContacts(r.data)).catch(() => {});
    API.get('/sms/templates').then((r) => setTemplates(r.data)).catch(() => {});
  }, []);

  const addRecipient = (phone) => {
    const cleaned = phone.replace(/[^0-9+]/g, '');
    if (!cleaned || cleaned.length < 7) return;
    if (recipients.includes(cleaned)) return;
    setRecipients([...recipients, cleaned]);
    setRecipientInput('');
  };

  const removeRecipient = (phone) => {
    setRecipients(recipients.filter((r) => r !== phone));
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
      const res = await API.post('/sms/send', {
        recipients,
        message,
        senderId: senderId || undefined,
      });
      setResult(res.data);
      toast.success('SMS gönderimi tamamlandı!');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Gönderim başarısız');
    } finally {
      setSending(false);
    }
  };

  const toggleAllContacts = () => {
    if (recipients.length === contacts.length) {
      setRecipients([]);
    } else {
      setRecipients(contacts.map((c) => c.phone));
    }
  };

  const groupedContacts = contacts.reduce((groups, contact) => {
    const key = contact.group_name || 'Genel';
    if (!groups[key]) groups[key] = [];
    groups[key].push(contact);
    return groups;
  }, {});

  return (
    <div>
      <h2 style={{ fontSize: '22px', fontWeight: 700, marginBottom: '24px' }}>
        SMS Gönder
      </h2>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 320px', gap: '20px' }} className="send-layout">
        <div className="card">
          <form onSubmit={handleSend}>
            <div className="form-group">
              <label className="form-label">Mesaj</label>
              <textarea
                className="form-textarea"
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="SMS mesajınızı yazın..."
                rows={4}
                required
              />
              <div className="char-count">{message.length} karakter</div>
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
                  <span key={r} className="recipient-tag">
                    {r}
                    <button onClick={() => removeRecipient(r)}>×</button>
                  </span>
                ))}
              </div>
            </div>

            <button
              type="submit"
              className={`btn btn-primary btn-block ${sending ? 'btn-loading' : ''}`}
              disabled={sending || recipients.length === 0 || !message}
            >
              {sending ? '⏳ Gönderiliyor...' : `✉️ ${recipients.length} Kişiye Gönder (${recipients.length} SMS)`}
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
                  {recipients.length === contacts.length ? 'Tümünü Kaldır' : 'Tümünü Seç'}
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
                        color: recipients.includes(c.phone) ? 'var(--accent)' : 'inherit'
                      }}
                      onClick={() => {
                        recipients.includes(c.phone)
                          ? removeRecipient(c.phone)
                          : setRecipients([...recipients, c.phone]);
                      }}
                    >
                      <input
                        type="checkbox"
                        checked={recipients.includes(c.phone)}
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