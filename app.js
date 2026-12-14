const socket = io();
const $ = id => document.getElementById(id);
const screens = ["home","waiting","game","finished"];
let room = null, myId = null, isHost = false, canVote = false, voted = false, comments = [];
let toastTimer;
socket.on("connect", () => { myId = socket.id; });
function showScreen(id) { screens.forEach(name => $(name).classList.toggle("hidden", name !== id)); }
function toast(message) { const el=$("toast"); el.textContent=message; el.classList.add("show"); clearTimeout(toastTimer); toastTimer=setTimeout(()=>el.classList.remove("show"),2800); }
function ask(event, data={}) { return new Promise(resolve => socket.emit(event, data, resolve)); }
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, ch => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch])); }
function renderRoom(data) {
  room=data; isHost=data.hostId===myId;
  $("displayCode").textContent=data.code;
  $("playerCount").textContent=`${data.players.length} players`;
  $("playerList").innerHTML=data.players.map(p=>`<span class="chip ${p.isHost?"host":""}">${escapeHtml(p.name)}${p.connected?"":" · offline"}</span>`).join("");
  $("hostControls").classList.toggle("hidden",!isHost);
  $("guestMessage").classList.toggle("hidden",isHost);
  $("startGame").disabled=data.players.length<3;
}
function renderComments() {
  ["commentsFeed","commentsFeedGame"].forEach(id=>{
    const el=$(id); if(!el)return;
    el.innerHTML=comments.length?comments.map(c=>`<div class="bubble"><b>ANONYMOUS</b><span>${escapeHtml(c.text)}</span></div>`).join(""):'<div class="empty">No comments yet. Start the conversation!</div>';
    el.scrollTop=el.scrollHeight;
  });
}
$("createForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const result=await ask("room:create",{name:$("hostName").value});
  if(result?.error)return toast(result.error);
  showScreen("waiting");
});
$("joinForm").addEventListener("submit",async e=>{
  e.preventDefault();
  const result=await ask("room:join",{name:$("joinName").value,code:$("roomCode").value});
  if(result?.error)return toast(result.error);
  showScreen("waiting");
});
socket.on("room:update",data=>{renderRoom(data);if(data.status==="waiting")showScreen("waiting");});
socket.on("comments:history",items=>{comments=Array.isArray(items)?items:[];renderComments();});
socket.on("comments:new",item=>{comments.push(item);comments=comments.slice(-100);renderComments();});
async function submitComment(e,inputId){e.preventDefault();const input=$(inputId);const text=input.value.trim();if(!text)return;const result=await ask("comments:post",{text});if(result?.error)return toast(result.error);input.value="";}
$("commentForm").addEventListener("submit",e=>submitComment(e,"commentInput"));
$("commentFormGame").addEventListener("submit",e=>submitComment(e,"commentInputGame"));
$("copyCode").onclick=async()=>{try{await navigator.clipboard.writeText(room.code);toast("Room code copied!");}catch{toast("Room code: "+room.code);}};
$("leaveWaiting").onclick=()=>location.reload();
$("startGame").onclick=async()=>{const result=await ask("game:start");if(result?.error)toast(result.error);};
function roundStarted(data){
  canVote=false;voted=false;
  $("roundPill").textContent=`ROUND ${data.roundNumber} / ${data.totalRounds}`;
  $("progressBar").style.width=`${(data.roundNumber-1)/data.totalRounds*100}%`;
  $("targetName").textContent=data.player;$("targetSub").textContent="What do you think?";
  $("voteArea").classList.add("hidden");$("observerArea").classList.add("hidden");$("resultsArea").classList.add("hidden");
  $("voteStatus").textContent="Waiting for votes…";
  document.querySelectorAll(".votes button").forEach(b=>b.disabled=false);
  showScreen("game");
}
socket.on("round:started",roundStarted);
socket.on("round:can-vote",()=>{canVote=true;$("voteArea").classList.remove("hidden");$("voteStatus").textContent="Your vote is private. Choose one.";});
socket.on("round:observer",()=>{$("observerArea").classList.remove("hidden");$("targetSub").textContent="Your turn! Your friends are voting on you.";});
document.querySelectorAll(".votes button").forEach(button=>button.addEventListener("click",async()=>{
  if(!canVote||voted)return;
  document.querySelectorAll(".votes button").forEach(b=>b.disabled=true);
  const result=await ask("vote:submit",{choice:button.dataset.choice});
  if(result?.error){document.querySelectorAll(".votes button").forEach(b=>b.disabled=false);return toast(result.error);}
  voted=true;canVote=false;$("voteArea").classList.add("hidden");$("voteStatus").textContent="Vote locked in! Waiting for the others…";
}));
socket.on("round:progress",data=>{$("voteStatus").textContent=`${data.submitted} of ${data.total} votes submitted`;});
socket.on("round:results",data=>{
  canVote=false;$("voteArea").classList.add("hidden");$("observerArea").classList.add("hidden");
  $("progressBar").style.width=`${data.roundNumber/data.totalRounds*100}%`;
  $("voteStatus").textContent="Round complete";$("resultsTitle").textContent=`${data.player}'s results`;
  const rows=[["❤️","Likes","like","#f472a6"],["💍","Would say yes","yes","#55d6a2"],["🥰","Interested","interested","#a78bfa"],["🙅","Passes","reject","#f18b83"]];
  const max=Math.max(1,...rows.map(r=>data.counts[r[2]]));
  $("resultRows").innerHTML=rows.map(([emoji,label,key,color])=>`<div class="result"><div class="result-label"><span>${emoji} ${label}</span><b>${data.counts[key]}</b></div><div class="bar"><i style="width:${data.counts[key]/max*100}%;background:${color}"></i></div></div>`).join("");
  $("nextRound").classList.toggle("hidden",!isHost);$("nextHint").classList.toggle("hidden",isHost);
  $("nextRound").textContent=data.isLast?"Finish game":"Next person →";
  $("resultsArea").classList.remove("hidden");
});
$("nextRound").onclick=async()=>{const result=await ask("game:next");if(result?.error)toast(result.error);};
socket.on("game:finished",()=>showScreen("finished"));
$("backHome").onclick=()=>location.reload();
socket.on("connect_error",()=>toast("Connection problem. Refresh the page and try again."));
