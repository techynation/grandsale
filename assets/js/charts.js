let chart;
export function renderSalesChart(rows,decimals,symbol){
 const el=document.getElementById("sales-chart");if(!el||!window.Chart)return;
 const labels=rows.map(x=>x[0]),values=rows.map(x=>Number(x[1])/10**decimals);
 if(chart)chart.destroy();
 chart=new Chart(el,{type:"line",data:{labels,datasets:[{label:`${symbol} distributed`,data:values,borderColor:"#55d6a0",backgroundColor:"rgba(85,214,160,.10)",fill:true,tension:.35,pointRadius:2,borderWidth:2}]},options:{responsive:true,maintainAspectRatio:false,plugins:{legend:{display:false}},scales:{x:{ticks:{color:"#91aaa0",maxTicksLimit:7},grid:{display:false}},y:{ticks:{color:"#91aaa0"},grid:{color:"rgba(145,170,160,.12)"}}}}});
}
