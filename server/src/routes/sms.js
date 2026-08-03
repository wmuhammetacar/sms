const express = require('express');
const { prepareGet, prepareExecute, prepareAll } = require('../models/db');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');
const { sendSMS } = require('../utils/smsProvider');
const dotenv = require('dotenv');
const path = require('path');

dotenv.config({ path: path.join(__dirname, '..', '..', '.env') });

const router = express.Router();

router.use(authMiddleware);

router.post('/send', async (req, res) => {
  const { recipients, message, senderId } = req.body;
  const userId = req.user.id;

  if (!recipients || !message) {
    return res.status(400).json({ error: 'Alıcı numara ve mesaj zorunludur' });
  }

  const user = prepareGet('SELECT balance FROM users WHERE id = ?', [userId]);
  const smsPerCredit = parseFloat(
    (prepareGet('SELECT value FROM settings WHERE key = ?', ['sms_per_credit']) || {}).value || '1'
  );

  const recipientList = Array.isArray(recipients) ? recipients : [recipients];
  const totalCredits = recipientList.length * smsPerCredit;

  if (user.balance < totalCredits) {
    return res.status(400).json({
      error: 'Yetersiz bakiye',
      required: totalCredits,
      available: user.balance
    });
  }

  const results = [];
  let successCount = 0;
  let failCount = 0;

  for (const recipient of recipientList) {
    try {
      const smsResult = await sendSMS(recipient, message, senderId || 'SMS Panel');

      prepareExecute(
        'INSERT INTO sms_logs (user_id, recipient, message, sender_id, status, credits_used) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, recipient, message, senderId, smsResult.success ? 'sent' : 'failed', smsPerCredit]
      );
      results.push({ recipient, status: smsResult.success ? 'sent' : 'failed', detail: smsResult.message });

      if (smsResult.success) {
        prepareExecute('UPDATE users SET balance = balance - ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [smsPerCredit, userId]);
        prepareExecute(
          'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
          [userId, -smsPerCredit, 'subtract', `SMS gönderimi: ${recipient}`]
        );
        successCount++;
      } else {
        failCount++;
      }
    } catch (err) {
      prepareExecute(
        'INSERT INTO sms_logs (user_id, recipient, message, sender_id, status, credits_used) VALUES (?, ?, ?, ?, ?, ?)',
        [userId, recipient, message, senderId, 'failed', 0]
      );
      results.push({ recipient, status: 'failed', detail: err.message });
      failCount++;
    }
  }

  const updatedUser = prepareGet('SELECT balance FROM users WHERE id = ?', [userId]);

  res.json({
    message: `${successCount} başarılı, ${failCount} başarısız`,
    totalSent: successCount,
    totalFailed: failCount,
    results,
    remainingBalance: updatedUser.balance
  });
});

router.get('/history', (req, res) => {
  const userId = req.user.id;
  const { page = 1, limit = 20, status = 'all' } = req.query;
  const offset = (page - 1) * limit;

  // Build query based on role and optional status filter
  let logs = [];
  if (req.user.role === 'admin') {
    if (status && status !== 'all') {
      logs = prepareAll(
        'SELECT sl.*, u.username, u.fullname FROM sms_logs sl LEFT JOIN users u ON sl.user_id = u.id WHERE sl.status = ? ORDER BY sl.created_at DESC LIMIT ? OFFSET ?',
        [status, parseInt(limit), offset]
      );
    } else {
      logs = prepareAll(
        'SELECT sl.*, u.username, u.fullname FROM sms_logs sl LEFT JOIN users u ON sl.user_id = u.id ORDER BY sl.created_at DESC LIMIT ? OFFSET ?',
        [parseInt(limit), offset]
      );
    }
  } else {
    if (status && status !== 'all') {
      logs = prepareAll(
        'SELECT * FROM sms_logs WHERE user_id = ? AND status = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
        [userId, status, parseInt(limit), offset]
      );
    } else {
      logs = prepareAll(
        'SELECT * FROM sms_logs WHERE user_id = ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
        [userId, parseInt(limit), offset]
      );
    }
  }

  const countQuery = req.user.role === 'admin'
    ? status && status !== 'all'
      ? prepareGet('SELECT COUNT(*) as total FROM sms_logs WHERE status = ?', [status])
      : prepareGet('SELECT COUNT(*) as total FROM sms_logs')
    : status && status !== 'all'
      ? prepareGet('SELECT COUNT(*) as total FROM sms_logs WHERE user_id = ? AND status = ?', [userId, status])
      : prepareGet('SELECT COUNT(*) as total FROM sms_logs WHERE user_id = ?', [userId]);

  const total = countQuery?.total || 0;

  res.json({ logs, total, page: parseInt(page), limit: parseInt(limit) });
});


router.get('/balance', (req, res) => {
  const user = prepareGet('SELECT balance FROM users WHERE id = ?', [req.user.id]);

  const transactions = prepareAll(
    'SELECT * FROM balance_transactions WHERE user_id = ? ORDER BY created_at DESC LIMIT 50',
    [req.user.id]
  );

  const today = new Date().toISOString().split('T')[0];
  const todaySms = prepareGet(
    "SELECT COUNT(*) as count FROM sms_logs WHERE user_id = ? AND status = 'sent' AND date(created_at) = ?",
    [req.user.id, today]
  );

  res.json({
    balance: user?.balance || 0,
    todaySent: todaySms?.count || 0,
    transactions
  });
});

router.post('/balance/add', authMiddleware, adminMiddleware, (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Bu işlem için admin yetkisi gerekli' });
  }

  const { userId, amount, description } = req.body;
  if (!userId || !amount || amount <= 0) {
    return res.status(400).json({ error: 'Kullanıcı ID ve pozitif miktar zorunludur' });
  }

  prepareExecute('UPDATE users SET balance = balance + ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [amount, userId]);
  prepareExecute(
    'INSERT INTO balance_transactions (user_id, amount, type, description) VALUES (?, ?, ?, ?)',
    [userId, amount, 'add', description || 'Admin tarafından bakiye eklendi']
  );

  const user = prepareGet('SELECT username, balance FROM users WHERE id = ?', [userId]);

  res.json({ message: `${user.username} kullanıcısına ${amount} kredi eklendi`, newBalance: user.balance });
});

router.get('/templates', (req, res) => {
  const templates = prepareAll('SELECT * FROM sms_templates WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json(templates);
});

router.post('/templates', (req, res) => {
  const { title, content } = req.body;
  if (!title || !content) {
    return res.status(400).json({ error: 'Başlık ve içerik zorunludur' });
  }

  prepareExecute(
    'INSERT INTO sms_templates (user_id, title, content) VALUES (?, ?, ?)',
    [req.user.id, title, content]
  );

  res.status(201).json({ title, content });
});

router.delete('/templates/:id', (req, res) => {
  const template = prepareGet('SELECT * FROM sms_templates WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!template) {
    return res.status(404).json({ error: 'Şablon bulunamadı' });
  }

  prepareExecute('DELETE FROM sms_templates WHERE id = ?', [req.params.id]);
  res.json({ message: 'Şablon silindi' });
});

router.get('/contacts', (req, res) => {
  const contacts = prepareAll('SELECT * FROM contacts WHERE user_id = ? ORDER BY created_at DESC', [req.user.id]);
  res.json(contacts);
});

router.post('/contacts', (req, res) => {
  const { phone, fullname, group_name } = req.body;
  if (!phone) {
    return res.status(400).json({ error: 'Telefon numarası zorunludur' });
  }

  prepareExecute(
    'INSERT INTO contacts (user_id, phone, fullname, group_name) VALUES (?, ?, ?, ?)',
    [req.user.id, phone, fullname || '', group_name || 'Genel']
  );

  res.status(201).json({ id: null, phone, fullname, group_name: group_name || 'Genel' });
});

router.delete('/contacts/:id', (req, res) => {
  const contact = prepareGet('SELECT * FROM contacts WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
  if (!contact) {
    return res.status(404).json({ error: 'Kişi bulunamadı' });
  }
  prepareExecute('DELETE FROM contacts WHERE id = ?', [req.params.id]);
  res.json({ message: 'Kişi silindi' });
});

router.get('/dashboard', (req, res) => {
  const userId = req.user.role === 'admin' ? null : req.user.id;

  const totalSms = prepareGet(
    userId
      ? 'SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ?'
      : 'SELECT COUNT(*) as cnt FROM sms_logs',
    userId ? [userId] : []
  );

  const totalSent = prepareGet(
    userId
      ? "SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ? AND status = 'sent'"
      : "SELECT COUNT(*) as cnt FROM sms_logs WHERE status = 'sent'",
    userId ? [userId] : []
  );

  const totalFailed = prepareGet(
    userId
      ? "SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ? AND status = 'failed'"
      : "SELECT COUNT(*) as cnt FROM sms_logs WHERE status = 'failed'",
    userId ? [userId] : []
  );

  const today = new Date().toISOString().split('T')[0];
  const todaySMS = prepareGet(
    userId
      ? "SELECT COUNT(*) as cnt FROM sms_logs WHERE user_id = ? AND status = 'sent' AND date(created_at) = ?"
      : "SELECT COUNT(*) as cnt FROM sms_logs WHERE status = 'sent' AND date(created_at) = ?",
    userId ? [userId, today] : [today]
  );

  const userBalance = prepareGet('SELECT balance FROM users WHERE id = ?', [req.user.id]);

  let totalUsers = 0;
  let activeUsers = 0;
  if (req.user.role === 'admin') {
    totalUsers = prepareGet('SELECT COUNT(*) as cnt FROM users')?.cnt || 0;
    activeUsers = prepareGet('SELECT COUNT(*) as cnt FROM users WHERE is_active = 1')?.cnt || 0;
  }

  res.json({
    totalSMS: totalSms?.cnt || 0,
    totalSent: totalSent?.cnt || 0,
    totalFailed: totalFailed?.cnt || 0,
    todaySMS: todaySMS?.cnt || 0,
    balance: userBalance?.balance || 0,
    totalUsers,
    activeUsers
  });
});

router.get('/settings', (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Bu işlem için admin yetkisi gerekli' });
  }
  const settings = prepareAll('SELECT * FROM settings');
  res.json(settings);
});

router.put('/settings', (req, res) => {
  if (req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Bu işlem için admin yetkisi gerekli' });
  }

  const { key, value } = req.body;
  if (!key) {
    return res.status(400).json({ error: 'Key zorunludur' });
  }

  prepareExecute('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)', [key, value]);
  res.json({ message: 'Ayar güncellendi' });
});

module.exports = router;