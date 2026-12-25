// DEMO TRANSPORT BEGIN
// Only this adapter chooses fictional guests and generates scripted messages.
// A future live adapter must let the server own eligibility, queueing and room membership.
const demoTransport=Object.freeze({
 mode:'demo',
 eligible(guests,excluded,isEligible){return guests.filter(guest=>!excluded.has(guest.id)&&isEligible(guest))},
 choose(guests){return guests.length?guests[Math.floor(Math.random()*guests.length)]:null},
 greeting(){return [{me:false,text:'hey, how’s it going?'}]},
 exchange(guest,message){return [{me:true,text:message},{me:false,text:guest.reply}]}
});
// DEMO TRANSPORT END
