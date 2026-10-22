import { adminProxy } from "../apps/admin/dev-proxy.ts";
export default {root:new URL('../apps/admin/',import.meta.url).pathname,server:{host:'127.0.0.1',port:5197,strictPort:true,proxy:{'/api':adminProxy('http://127.0.0.1:3110')}}};
