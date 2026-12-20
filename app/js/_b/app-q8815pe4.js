function st(t,n=""){try{let o=localStorage.getItem("aw_"+t);return o===null?n:o}catch{return n}}function ae(t,n){try{localStorage.setItem("aw_"+t,String(n))}catch{}}function oe(t,n,o){let e=st(t,"");return n.includes(e)?e:o}function gt(t,n=8){let o=0,e=()=>{if(window.scrollTo(0,t),Math.abs(window.scrollY-t)>3&&o++<n)setTimeout(e,120)};requestAnimationFrame(e)}
export{st,ae,oe,gt};

//# debugId=443C6CC7F2CA708564756E2164756E21
