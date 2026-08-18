import React from 'react';

// Ortak sayfalama kontrolü: page, total, limit state'ini aşağıdan alır.
function Pagination({ page, total, limit, onChange }) {
  const totalPages = Math.max(1, Math.ceil((total || 0) / limit));
  if (totalPages <= 1) return null;
  return (
    <div className="pagination">
      <button disabled={page <= 1} onClick={() => onChange(page - 1)}>← Önceki</button>
      <span>Sayfa {page} / {totalPages}</span>
      <button disabled={page >= totalPages} onClick={() => onChange(page + 1)}>Sonraki →</button>
    </div>
  );
}

export default Pagination;