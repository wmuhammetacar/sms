const express = require('express');
const { prepareGet, prepareExecute, prepareAll } = require('../models/db');
const { authMiddleware, adminMiddleware } = require('../middleware/auth');

const router = express.Router();

router.use(authMiddleware);

router.get('/', adminMiddleware, (req, res) => {
  const { page = 1, limit = 20, search = '' } = req.query;
  const offset = (page - 1) * limit;

  let users, total;
  if (search) {
    users = prepareAll(
      'SELECT id, username, fullname, email, role, balance, is_active, created_at FROM users WHERE username LIKE ? OR fullname LIKE ? ORDER BY created_at DESC LIMIT ? OFFSET ?',
      [`%${search}%`, `%${search}%`, parseInt(limit), offset]
    );
    total = prepareGet(
      'SELECT COUNT(*) as count FROM users WHERE username LIKE ? OR fullname LIKE ?',
      [`%${search}%`, `%${search}%`]
    )?.count || 0;
  } else {
    users = prepareAll(
      'SELECT id, username, fullname, email, role, balance, is_active, created_at FROM users ORDER BY created_at DESC LIMIT ? OFFSET ?',
      [parseInt(limit), offset]
    );
    total = prepareGet('SELECT COUNT(*) as count FROM users')?.count || 0;
  }

  res.json({ users, total, page: parseInt(page), limit: parseInt(limit) });
});

router.put('/:id/status', adminMiddleware, (req, res) => {
  const { is_active } = req.body;
  prepareExecute('UPDATE users SET is_active = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [is_active ? 1 : 0, req.params.id]);
  res.json({ message: 'Kullanıcı durumu güncellendi' });
});

router.delete('/:id', adminMiddleware, (req, res) => {
  if (parseInt(req.params.id) === req.user.id) {
    return res.status(400).json({ error: 'Kendinizi silemezsiniz' });
  }
  // Delete related records to avoid foreign‑key violations
  prepareExecute('DELETE FROM sms_logs WHERE user_id = ?', [req.params.id]);
  prepareExecute('DELETE FROM balance_transactions WHERE user_id = ?', [req.params.id]);
  prepareExecute('DELETE FROM sms_templates WHERE user_id = ?', [req.params.id]);
  prepareExecute('DELETE FROM contacts WHERE user_id = ?', [req.params.id]);
  // Finally delete the user record
  prepareExecute('DELETE FROM users WHERE id = ?', [req.params.id]);
  res.json({ message: 'Kullanıcı silindi' });
});

module.exports = router;