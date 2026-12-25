import{a as e}from"./sessionPermalink-3k98a9nq.js";var t=`xangi-extension-setup:`;function n(e){return`${t}${e}`}function r(e){if(!e)return null;try{let t=JSON.parse(e);return typeof t.prompt!=`string`||!t.prompt.trim()||typeof t.displayMessage!=`string`||!t.displayMessage.trim()?null:{prompt:t.prompt,displayMessage:t.displayMessage}}catch{return null}}function i(e,t){return`<system-context>
${e}
</system-context>

${t}`}function a(t){window.sessionStorage.setItem(n(t.sessionId),JSON.stringify({prompt:t.prompt,displayMessage:t.displayMessage})),window.location.assign(e(t.sessionId))}export{r as i,n,a as r,i as t};