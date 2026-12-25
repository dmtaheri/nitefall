
(function(){
 var title=document.getElementById('startup-title'),message=document.getElementById('startup-message'),reload=document.getElementById('startup-reload');if(reload)reload.addEventListener('click',function(){window.location.reload();});
 if(title)title.textContent='Loading Nitefall…';
 if(message)message.textContent='Getting the local video chat room ready.';
 function showProblem(){var t=document.getElementById('startup-title'),m=document.getElementById('startup-message');if(t)t.textContent='Nitefall could not start in this view';if(m)m.textContent='Open the hosted website directly in Safari over HTTPS. If you already did, reload the page and make sure JavaScript is enabled.';var spin=document.getElementById('startup-spinner'),retry=document.getElementById('startup-reload');if(spin)spin.hidden=true;if(retry)retry.hidden=false;}
 window.addEventListener('error',showProblem);
 window.addEventListener('unhandledrejection',showProblem);
 setTimeout(function(){if(document.getElementById('startup-title'))showProblem();},7000);
})();
