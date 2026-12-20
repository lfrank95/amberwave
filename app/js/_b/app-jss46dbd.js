function it(t,n=""){try{let o=localStorage.getItem("aw_"+t);return o===null?n:o}catch{return n}}function ae(t,n){try{localStorage.setItem("aw_"+t,String(n))}catch{}}function ce(t,n,o){let e=it(t,"");return n.includes(e)?e:o}function kt(t,n=8){let o=0,e=()=>{if(window.scrollTo(0,t),Math.abs(window.scrollY-t)>3&&o++<n)setTimeout(e,120)};requestAnimationFrame(e)}
export{it,ae,ce,kt};

//# debugId=FA1A190BF56DC44964756E2164756E21
