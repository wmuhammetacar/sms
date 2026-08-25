import React from 'react';

const paths = {
  dashboard: (
    <>
      <rect x="3" y="3" width="7.5" height="9" rx="1.5" />
      <rect x="13.5" y="3" width="7.5" height="6" rx="1.5" />
      <rect x="13.5" y="12.5" width="7.5" height="8.5" rx="1.5" />
      <rect x="3" y="15.5" width="7.5" height="5.5" rx="1.5" />
    </>
  ),
  send: (
    <>
      <path d="M21 3 3 10.5l7 3M21 3l-7.5 13-3.5-2.5M21 3 10.5 20l-2.5-6.5" />
    </>
  ),
  campaigns: (
    <>
      <path d="M3 11l18-3v9L3 13v-2z" />
      <path d="M11.5 14.5v3.8a1.7 1.7 0 1 1-3.4 0" />
    </>
  ),
  history: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3.5 2" />
    </>
  ),
  contacts: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
      <circle cx="17.5" cy="9" r="2.5" />
      <path d="M16 15c2.8.1 4.8 1.7 5.5 4.5" />
    </>
  ),
  optouts: (
    <>
      <path d="M4.2 4.2l15.6 15.6" />
      <path d="M5.5 7.2a9 9 0 0 0 11.3 11.3M9 3.6A9 9 0 0 1 20.4 15" />
    </>
  ),
  invalid: (
    <>
      <rect x="6.5" y="2.5" width="11" height="19" rx="2" />
      <path d="M10.5 5h3" />
      <path d="M12 17h.01" />
    </>
  ),
  templates: (
    <>
      <path d="M7 3h10a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z" />
      <path d="M9.5 8h5M9.5 12h5M9.5 16h3" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20c.8-3.2 3.4-5 6.5-5s5.7 1.8 6.5 5" />
      <path d="M15.5 4.6a3.5 3.5 0 0 1 0 6.8M18.5 15.3c1.7.6 2.8 1.8 3 3.7" />
    </>
  ),
  settings: (
    <>
      <circle cx="12" cy="12" r="3" />
      <path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M18.7 5.3l-2.1 2.1M7.4 16.6l-2.1 2.1" />
    </>
  ),
  profile: (
    <>
      <circle cx="12" cy="8" r="4" />
      <path d="M4 20.5c.9-3.6 4-5.5 8-5.5s7.1 1.9 8 5.5" />
    </>
  ),
  logout: (
    <>
      <path d="M9 3.5H6a1.5 1.5 0 0 0-1.5 1.5v14A1.5 1.5 0 0 0 6 20.5h3" />
      <path d="M15 16l4-4-4-4M19 12H9.5" />
    </>
  ),
  search: (
    <>
      <circle cx="10.5" cy="10.5" r="6.5" />
      <path d="M15.5 15.5L21 21" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  download: (
    <>
      <path d="M12 3v11M7.5 10.5L12 15l4.5-4.5" />
      <path d="M4 17v2.5a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 19.5V17" />
    </>
  ),
  upload: (
    <>
      <path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" />
      <path d="M4 16v2.5a1.5 1.5 0 0 0 1.5 1.5h13A1.5 1.5 0 0 0 20 18.5V16" />
    </>
  ),
  refresh: (
    <>
      <path d="M20.5 12a8.5 8.5 0 1 1-2.5-6L20.5 8" />
      <path d="M20.5 3.5V8h-4.5" />
    </>
  ),
  check: <path d="M4.5 12.5l5 5L19.5 6.5" />,
  ban: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M5.7 5.7l12.6 12.6" />
    </>
  ),
  info: (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.5h.01" />
    </>
  ),
  alert: (
    <>
      <path d="M10.3 3.8 2.6 17a1.8 1.8 0 0 0 1.6 2.7h15.6a1.8 1.8 0 0 0 1.6-2.7L13.7 3.8a1.9 1.9 0 0 0-3.4 0z" />
      <path d="M12 9v4M12 16.5h.01" />
    </>
  ),
  'chevron-left': <path d="M14.5 5.5L8 12l6.5 6.5" />,
  'chevron-right': <path d="M9.5 5.5L16 12l-6.5 6.5" />,
  filter: (
    <>
      <path d="M3.5 5h17l-6.5 7.5V19l-4-1.8v-4.7L3.5 5z" />
    </>
  ),
  message: (
    <>
      <path d="M4 4.5h16a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H9.5L5 20v-3.5H4a1 1 0 0 1-1-1v-10a1 1 0 0 1 1-1z" />
    </>
  ),
  'phone-off': (
    <>
      <path d="M4 4l16 16" />
      <path d="M7 3.5h2.5a1 1 0 0 1 1 1l.5 3.4a1 1 0 0 1-.6 1.1L8.6 10a12 12 0 0 0 5.4 5.4l1-1.8a1 1 0 0 1 1.1-.6l3.4.5a1 1 0 0 1 1 1V18a1.5 1.5 0 0 1-1.6 1.5C10 19 5 14 3.5 5.1A1.5 1.5 0 0 1 5 3.5" />
    </>
  ),
  play: <path d="M5 3l14 9-14 9V3z" />,
  pause: <path d="M6 4h4v16H6zM14 4h4v16h-4z" />,
  'x-circle': (
    <>
      <circle cx="12" cy="12" r="9" />
      <path d="M15 9l-6 6M9 9l6 6" />
    </>
  ),
};

function Icon({ name, size = 18, ...props }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      {...props}
    >
      {paths[name] || paths.info}
    </svg>
  );
}

export default Icon;