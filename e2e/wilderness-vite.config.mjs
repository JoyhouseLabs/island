export default {root:new URL('../open/apps/web/',import.meta.url).pathname,server:{proxy:{'/api':{target:'http://127.0.0.1:3112',ws:true}}}};
