import{a}from"./sessionPermalink-BrVM4seq.js";var t=`xangi-extension-setup:`;function n(a){return`${t}${a}`}function r(a){if(!a)return null;try{let t=JSON.parse(a);return typeof t.prompt!=`string`||!t.prompt.trim()||typeof t.displayMessage!=`string`||!t.displayMessage.trim()?null:{prompt:t.prompt,displayMessage:t.displayMessage}}catch{return null}}function i(a,t){return`<system-context>
${a}
</system-context>

${t}`}function e(t){window.sessionStorage.setItem(n(t.sessionId),JSON.stringify({prompt:t.prompt,displayMessage:t.displayMessage})),window.location.assign(a(t.sessionId))}export{r as i,n,e as r,i as t};