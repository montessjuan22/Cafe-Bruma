// Fotografías realistas locales por producto (y respaldo SVG en caso de requerirse)
window.PRODUCT_PHOTOS = {
  americano: '/images/products/americano.jpg',
  cappuccino: '/images/products/cappuccino.jpg',
  latte: '/images/products/latte.jpg',
  matcha: '/images/products/matcha.jpg',
  chai: '/images/products/chai.jpg',
  'lemon-tea': '/images/products/lemon-tea.jpg',
  soda: '/images/products/soda.jpg',
  chocolate: '/images/products/chocolate.jpg',
  'sandwich-tuna': '/images/products/sandwich-tuna.jpg',
  'sandwich-chicken': '/images/products/sandwich-chicken.jpg',
  croissant: '/images/products/croissant.jpg',
  pandebono: '/images/products/pandebono.jpg',
  coffee: '/images/products/coffee.jpg',
};

window.PRODUCT_ART = {
  americano: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#EFF6FF"/>
      <ellipse cx="40" cy="61" rx="22" ry="5" fill="#DBEAFE"/>
      <path d="M22 30H54V48C54 55.18 48.18 61 41 61H35C27.82 61 22 55.18 22 48V30Z" fill="#FFFFFF" stroke="#1E293B" stroke-width="2.5"/>
      <path d="M54 35H58C61.31 35 64 37.69 64 41C64 44.31 61.31 47 58 47H54" stroke="#1E293B" stroke-width="2.5" stroke-linecap="round"/>
      <ellipse cx="38" cy="30" rx="16" ry="4" fill="#451A03" stroke="#1E293B" stroke-width="2"/>
      <path d="M31 20C31 17 33 16 33 13M39 20C39 17 41 16 41 13M46 20C46 17 48 16 48 13" stroke="#94A3B8" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  cappuccino: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#FEF3C7"/>
      <ellipse cx="40" cy="61" rx="22" ry="5" fill="#FDE68A"/>
      <path d="M22 31H54V48C54 55.18 48.18 61 41 61H35C27.82 61 22 55.18 22 48V31Z" fill="#FFFFFF" stroke="#1E293B" stroke-width="2.5"/>
      <path d="M54 36H58C61.31 36 64 38.69 64 42C64 45.31 61.31 48 58 48H54" stroke="#1E293B" stroke-width="2.5" stroke-linecap="round"/>
      <ellipse cx="38" cy="31" rx="16" ry="5" fill="#92400E" stroke="#1E293B" stroke-width="2"/>
      <path d="M33 31C35 28.5 41 28.5 43 31C41 33.5 35 33.5 33 31Z" fill="#FEF3C7"/>
      <path d="M34 19C34 16 36 15 36 12M42 19C42 16 44 15 44 12" stroke="#D97706" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  latte: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#F3E8FF"/>
      <path d="M27 22H53L49 62H31L27 22Z" fill="#FFFFFF" stroke="#1E293B" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M29.5 38H50.5L48.5 58H31.5L29.5 38Z" fill="#D97706" fill-opacity="0.35"/>
      <path d="M28.5 31H51.5L50.5 38H29.5L28.5 31Z" fill="#92400E" fill-opacity="0.75"/>
      <ellipse cx="40" cy="22" rx="13" ry="3.5" fill="#FEF3C7" stroke="#1E293B" stroke-width="2"/>
      <path d="M44 12L41 22" stroke="#2563EB" stroke-width="2.5" stroke-linecap="round"/>
    </svg>`,
  matcha: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#ECFDF5"/>
      <path d="M27 24H53L50 61H30L27 24Z" fill="#FFFFFF" stroke="#1E293B" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M28.5 34H51.5L49 58H31L28.5 34Z" fill="#34D399" fill-opacity="0.65"/>
      <ellipse cx="40" cy="24" rx="13" ry="3.5" fill="#10B981" stroke="#1E293B" stroke-width="2"/>
      <rect x="33" y="39" width="7" height="7" rx="1.5" fill="#FFFFFF" fill-opacity="0.7"/>
      <rect x="42" y="45" width="6" height="6" rx="1.5" fill="#FFFFFF" fill-opacity="0.7"/>
    </svg>`,
  chai: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#FFF7ED"/>
      <path d="M24 30H54V50C54 56.63 48.63 62 42 62H36C29.37 62 24 56.63 24 50V30Z" fill="#FDBA74" fill-opacity="0.45" stroke="#1E293B" stroke-width="2.5"/>
      <path d="M54 35H58C61.31 35 64 37.69 64 41C64 44.31 61.31 47 58 47H54" stroke="#1E293B" stroke-width="2.5"/>
      <ellipse cx="39" cy="30" rx="15" ry="4" fill="#B45309" stroke="#1E293B" stroke-width="2"/>
      <circle cx="39" cy="30" r="2.5" fill="#FEF3C7"/>
      <path d="M34 19C34 16 36 15 36 12M43 19C43 16 45 15 45 12" stroke="#EA580C" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  'lemon-tea': `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#FEFCE8"/>
      <path d="M26 23H54L50 62H30L26 23Z" fill="#FDE047" fill-opacity="0.45" stroke="#1E293B" stroke-width="2.5" stroke-linejoin="round"/>
      <circle cx="51" cy="24" r="8" fill="#FACC15" stroke="#1E293B" stroke-width="2"/>
      <path d="M47 24H55M51 20V28" stroke="#FEF9C3" stroke-width="1.5"/>
      <path d="M38 13L42 29" stroke="#0284C7" stroke-width="2.5" stroke-linecap="round"/>
      <rect x="33" y="38" width="8" height="8" rx="2" fill="#FFFFFF" fill-opacity="0.75"/>
    </svg>`,
  soda: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#E0F2FE"/>
      <path d="M27 22H53L49 62H31L27 22Z" fill="#38BDF8" fill-opacity="0.4" stroke="#1E293B" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M29.5 40H50.5L49 59H31L29.5 40Z" fill="#F59E0B" fill-opacity="0.65"/>
      <circle cx="36" cy="33" r="2.5" fill="#FFFFFF"/>
      <circle cx="44" cy="29" r="2" fill="#FFFFFF"/>
      <circle cx="41" cy="48" r="2.5" fill="#FEF3C7"/>
      <path d="M45 12L42 26" stroke="#EC4899" stroke-width="2.5" stroke-linecap="round"/>
    </svg>`,
  chocolate: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#F5F3FF"/>
      <path d="M26 24H54L50 62H30L26 24Z" fill="#78350F" fill-opacity="0.85" stroke="#1E293B" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M26 24C29 18 51 18 54 24Z" fill="#FEF3C7" stroke="#1E293B" stroke-width="2"/>
      <circle cx="36" cy="21" r="1.5" fill="#78350F"/>
      <circle cx="43" cy="20" r="1.5" fill="#78350F"/>
      <path d="M44 11L42 20" stroke="#2563EB" stroke-width="2.5" stroke-linecap="round"/>
    </svg>`,
  'sandwich-tuna': `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#ECFDF5"/>
      <path d="M16 40C16 28 28 22 40 22C52 22 64 28 64 40H16Z" fill="#F59E0B" fill-opacity="0.55" stroke="#1E293B" stroke-width="2.5"/>
      <path d="M14 43C18 40 22 46 26 43C30 40 34 46 38 43C42 40 46 46 50 43C54 40 58 46 66 43" stroke="#16A34A" stroke-width="3" stroke-linecap="round"/>
      <rect x="18" y="46" width="44" height="6" rx="2" fill="#EF4444" fill-opacity="0.75"/>
      <rect x="16" y="52" width="48" height="9" rx="4" fill="#FDE68A" stroke="#1E293B" stroke-width="2.5"/>
    </svg>`,
  'sandwich-chicken': `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#FEF2F2"/>
      <path d="M18 39C18 27 28 23 40 23C52 23 62 27 62 39H18Z" fill="#D97706" fill-opacity="0.65" stroke="#1E293B" stroke-width="2.5"/>
      <rect x="17" y="40" width="46" height="5" rx="2" fill="#22C55E"/>
      <rect x="19" y="45" width="42" height="6" rx="2" fill="#FBBF24"/>
      <rect x="17" y="51" width="46" height="9" rx="4" fill="#F59E0B" fill-opacity="0.5" stroke="#1E293B" stroke-width="2.5"/>
    </svg>`,
  croissant: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#FFFBEB"/>
      <path d="M16 46C18 33 29 25 40 25C51 25 62 33 64 46C64 52 57 55 51 52C47 50 44 51 40 51C36 51 33 50 29 52C23 55 16 52 16 46Z" fill="#F59E0B" fill-opacity="0.75" stroke="#1E293B" stroke-width="2.5"/>
      <path d="M31 27L28 49M49 27L52 49M40 25V51" stroke="#92400E" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  pandebono: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#FFF7ED"/>
      <circle cx="31" cy="45" r="14" fill="#FBBF24" stroke="#1E293B" stroke-width="2.5"/>
      <circle cx="31" cy="45" r="4" fill="#FFF7ED" stroke="#1E293B" stroke-width="2"/>
      <ellipse cx="51" cy="41" rx="13" ry="11" fill="#F59E0B" fill-opacity="0.85" stroke="#1E293B" stroke-width="2.5"/>
      <path d="M47 37C49 35 53 35 55 37" stroke="#92400E" stroke-width="2" stroke-linecap="round"/>
    </svg>`,
  coffee: `
    <svg viewBox="0 0 80 80" fill="none" xmlns="http://www.w3.org/2000/svg">
      <rect width="80" height="80" rx="16" fill="#EFF6FF"/>
      <path d="M23 30H53V48C53 55 47 61 40 61H36C29 61 23 55 23 48V30Z" fill="#FFFFFF" stroke="#1E293B" stroke-width="2.5"/>
      <path d="M53 35H57C60 35 62 37.5 62 40.5C62 43.5 60 46 57 46H53" stroke="#1E293B" stroke-width="2.5"/>
      <ellipse cx="38" cy="30" rx="15" ry="4" fill="#78350F" stroke="#1E293B" stroke-width="2"/>
    </svg>`
};
