export const categories = [
 ['project-management','Quản lý dự án','Project Management'],
 ['ui-design','Thiết kế giao diện','UI Design'],
 ['data-analytics','Phân tích dữ liệu','Data Analytics'],
 ['localization','Bản địa hóa','Localization'],
 ['audio-podcasts','Âm thanh và podcast','Audio & Podcasts'],
 ['education','Đào tạo','Education'],
 ['video-production','Sản xuất video','Video Production'],
 ['photography','Nhiếp ảnh','Photography'],
 ['customer-support','Chăm sóc khách hàng','Customer Support'],
 ['game-development','Phát triển game','Game Development'],
 ['community-events','Sự kiện cộng đồng','Community Events'],
 ['marketing','Marketing','Marketing'],
 ['software','Phần mềm','Software'],
 ['productivity','Năng suất làm việc','Productivity'],
];
const normalized = value => String(value).normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[đĐ]/g,'d').toLowerCase().trim();
export function categoryId(value) {
 return categories.find(row => row.some(label => normalized(label) === normalized(value)))?.[0] ?? value;
}
export function categoryLabel(value, language) {
 const row = categories.find(row => row[0] === categoryId(value));
 return row ? row[language === 'en' ? 2 : 1] : value;
}
export function dealSlug(id, title) {
 if(id.length>110)return id;
 const name = normalized(title).replace(/^\[demo\]\s*/, '').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,64) || 'deal';
 return name + '--' + id;
}
export function campaignRouteId(value) {
 const separator = value.lastIndexOf('--');
 return separator > 0 ? value.slice(separator + 2) : value;
}
