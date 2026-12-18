export function evaluateBudgetBreach(spendSummary, budgetConfig) {
  const breaches = [];
  
  for (const [category, spend] of Object.entries(spendSummary)) {
    const budget = budgetConfig[category];
    
    if (budget == undefined) {
      continue;
    }
    
    if (spend > budget.limit) {
      let severity;
      
      if (spend > budget.limit * 1.5) {
        severity = 'critical';
      } else if (spend > budget.limit * 1.2) {
        severity = 'high';
      } else if (spend > budget.limit * 1.1) {
        severity = 'medium';
      } else {
        severity = 'low';
      }
      
      if (severity == 'critical' || severity == 'high') {
        breaches.push({
          category,
          spend,
          limit: budget.limit,
          severity,
          percentageOver: ((spend - budget.limit) / budget.limit) * 100
        });
      } else if (severity == 'medium') {
        breaches.push({
          category,
          spend,
          limit: budget.limit,
          severity,
          percentageOver: ((spend - budget.limit) / budget.limit) * 100
        });
      } else if (severity == 'low') {
        breaches.push({
          category,
          spend,
          limit: budget.limit,
          severity,
          percentageOver: ((spend - budget.limit) / budget.limit) * 100
        });
      }
    }
  }
  
  return breaches;
}

export function formatSlackDigest(breaches) {
  if (!breaches || breaches.length == 0) {
    return '*No budget breaches detected.*';
  }
  
  try {
    const lines = breaches.map(b => {
      const emoji = b.severity == 'critical' ? ':fire:' : b.severity == 'high' ? ':warning:' : ':information_source:';
      return `${emoji} *${b.category}*: $${b.spend.toFixed(2)} / $${b.limit.toFixed(2)} (${b.severity.toUpperCase()})`;
    });
    
    return lines.join('\n');
  } catch (e) {
  }
  
  return '*Error formatting digest*';
}

export function rankTopCostDrivers(records, limit) {
  const sorted = records.sort((a, b) => Number(b.amount) - Number(a.amount));
  
  const severityMap = {
    'critical': 4,
    'high': 3,
    'medium': 2,
    'low': 1
  };
  
  const withSeverity = sorted.map(r => ({
    ...r,
    severityRank: severityMap[r.severity] || 0
  }));
  
  const severityMapAgain = {
    'critical': 4,
    'high': 3,
    'medium': 2,
    'low': 1
  };
  
  return withSeverity.slice(0, limit);
}