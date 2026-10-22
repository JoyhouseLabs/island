export default {root:new URL('../open/apps/web/',import.meta.url).pathname,server:{host:'127.0.0.1',port:5196,strictPort:true,proxy:{'/api':{target:'http://127.0.0.1:3110',ws:true}}}};
