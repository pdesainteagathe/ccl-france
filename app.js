document.addEventListener('DOMContentLoaded', () => {
    // ===== DATA CONFIGURATION =====
    const deciles = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'];

    // Emissions moyennes par décile (en tCO2e/ménage/an) - Source: Pottier et al. (2020) - OFCE, Graphique 1
    const baseEmissions = [14.6, 16.7, 17.5, 19.2, 21.0, 22.5, 23.5, 25.5, 27.5, 32.5];

    // Parts de population par territoire (France entière)
    const popShares = {
        rural: 0.23,
        banlieue: 0.44,
        centre: 0.33
    };

    // Emissions par territoire - Source: Pottier et al. (2020) - OFCE, Graphique 1(b)
    const emissionsByTerritory = {
        rural: [17.5, 18.0, 20.0, 21.5, 24.5, 26.5, 26.5, 28.5, 30.5, 33.5],
        banlieue: [15.5, 16.5, 16.5, 18.5, 19.5, 22.0, 23.0, 25.5, 29.5, 35.0],
        centre: [11.5, 14.5, 15.5, 16.5, 17.0, 17.0, 19.5, 22.0, 22.5, 30.0]
    };

    // Emissions scope restreint (transport hors avion + logement) - Source: extraction graphiques
    const restrictedBaseEmissions = [2.4, 2.9, 3.4, 3.8, 3.8, 4.0, 3.9, 4.5, 4.9, 5.7];

    const restrictedEmissionsByTerritory = {
        rural: [2.9, 3.5, 4.3, 4.4, 4.5, 5.6, 6.3, 5.7, 5.2, 7.6],
        banlieue: [2.1, 3.0, 4.0, 4.2, 4.4, 4.7, 3.9, 6.0, 6.6, 7.8],
        centre: [2.1, 2.0, 1.9, 2.7, 2.5, 2.2, 2.5, 2.5, 3.1, 3.0]
    };

    // TVA sur le coût du carbone. Le prix du curseur est hors TVA ; la TVA est payée
    // par les ménages puis redistribuée avec les recettes (note de position CCL ETS 2).
    // Taux unique de 20 % sur les deux périmètres : approximation pour "toutes les
    // émissions", où certains produits (alimentation) ont un taux réduit.
    const VAT_RATE = 0.20;
    const priceWithVat = (price) => price * (1 + VAT_RATE);

    // ===== SUBSIDIES CONFIGURATION =====
    // Canonical (French) names — sent to the spreadsheet so vote data stays
    // language-agnostic. Display names come from translations.js per locale.
    const subsidiesNames = (typeof translations !== 'undefined' && translations.fr && Array.isArray(translations.fr.subsidies))
        ? translations.fr.subsidies
        : [];

    const getSubsidyDisplayName = (index) =>
        (typeof window.t === 'function' && Array.isArray(window.t('subsidies')) && window.t('subsidies')[index])
        || subsidiesNames[index]
        || '';

    // ===== STATE & UPDATES =====
    let state = {
        carbonPrice: 100,
        redistributionPercent: 100,
        ponderationPercent: 0,
        bonusPercent: 0,
        viewByTerritory: false,
        restrictedScope: false,
        // 'virement' | 'facture_electricite' — n'affecte pas le calcul, seulement le vote et l'export
        redistributionModality: 'virement',
        subsidies: subsidiesNames.map((name, i) => ({
            id: `sub_${i}`,
            name: name,
            percent: Math.round(100 / subsidiesNames.length)
        }))
    };

    // Ensure initial sum is exactly 100
    const currentSum = state.subsidies.reduce((a, b) => a + b.percent, 0);
    if (currentSum !== 100) {
        state.subsidies[0].percent += (100 - currentSum);
    }

    // ===== DATA GENERATION =====
    const calculateData = (state) => {
        const territories = ['rural', 'banlieue', 'centre'];

        // Sélection des données d'émissions en fonction du scope
        const currentBaseEmissions = state.restrictedScope ? restrictedBaseEmissions : baseEmissions;
        const currentEmissionsByTerritory = state.restrictedScope ? restrictedEmissionsByTerritory : emissionsByTerritory;

        // 1. Calcul des métriques globales pour le bonus rural
        const avgOverallEmissions = currentBaseEmissions.reduce((a, b) => a + b, 0) / 10;
        const avgOverallTax = avgOverallEmissions * priceWithVat(state.carbonPrice);
        const targetRuralBonusPerHH = 0.5 * avgOverallTax; // +50% surprime cible

        // 2. Passage initial : Calcul des bases pour les 30 groupes avec populations variables par décile
        let groupResults = [];
        let totalCollected = 0;

        for (let d = 0; d < 10; d++) {
            const decileNum = d + 1;
            const baseW = Math.pow(11 - decileNum, state.ponderationPercent / 25);

            // Définir des parts de population variables par décile (plus rural en bas, plus centre en haut)
            // Estimation calibrée pour coller aux BaseEmissions (Rural: ~35%->15%, Centre: ~28%->45%)
            let p_r = 0.35 - (d * 0.022); // 35% à D1, ~15% à D10
            let p_c = 0.28 + (d * 0.017); // 28% à D1, ~45% à D10
            let p_b = 1 - p_r - p_c;

            const dPop = { rural: p_r, banlieue: p_b, centre: p_c };

            territories.forEach(t => {
                const pop = dPop[t];
                const emission = currentEmissionsByTerritory[t][d];
                const tax = emission * priceWithVat(state.carbonPrice);

                groupResults.push({
                    decile: decileNum,
                    territory: t,
                    pop: pop,
                    tax: tax,
                    baseWeight: baseW * pop
                });

                totalCollected += tax * pop;
            });
        }

        const totalToRedistribute = totalCollected * (state.redistributionPercent / 100);
        const totalBaseWeight = groupResults.reduce((sum, g) => sum + g.baseWeight, 0);

        // Redistribution de base (sans bonus rural)
        groupResults.forEach(g => {
            g.baseRedistribution = (g.baseWeight / totalBaseWeight) * totalToRedistribute;
        });

        // 3. Application du transfert Global (Centre -> Rural)
        const totalRuralPop = groupResults.filter(g => g.territory === 'rural').reduce((sum, g) => sum + g.pop, 0);
        const targetTotalTransfer = targetRuralBonusPerHH * totalRuralPop;
        const actualTotalTransfer = (state.bonusPercent / 100) * targetTotalTransfer;

        const totalCentreRedistribution = groupResults
            .filter(g => g.territory === 'centre')
            .reduce((sum, g) => sum + g.baseRedistribution, 0);

        // Calcul du pourcentage de perte homogène pour le Centre
        const centerLossFactor = totalCentreRedistribution > 0 ? Math.min(1, actualTotalTransfer / totalCentreRedistribution) : 0;
        const effectiveTransfer = centerLossFactor * totalCentreRedistribution;
        const ruralGainPerHH = totalRuralPop > 0 ? effectiveTransfer / totalRuralPop : 0;

        // 4. Calcul final des redistributions et impacts
        groupResults.forEach(g => {
            if (g.territory === 'centre') {
                g.redistribution = g.baseRedistribution * (1 - centerLossFactor);
            } else if (g.territory === 'rural') {
                g.redistribution = g.baseRedistribution + (ruralGainPerHH * g.pop);
            } else {
                g.redistribution = g.baseRedistribution;
            }

            g.netImpact = (g.redistribution / g.pop) - g.tax;
            g.taxCost = -g.tax;
        });

        // 3. Agrégation selon le mode de vue
        if (state.viewByTerritory) {
            return {
                labels: groupResults.map(g => `D${g.decile} ${g.territory[0].toUpperCase()}`),
                taxCost: groupResults.map(g => g.taxCost),
                netImpact: groupResults.map(g => g.netImpact),
                isTerritoryView: true
            };
        } else {
            // Vue par décile (moyenne pondérée)
            const decileData = deciles.map(d => {
                const groups = groupResults.filter(g => g.decile == d);
                const avgTax = groups.reduce((sum, g) => sum + g.tax * g.pop, 0); // popShares sum to 1 per decile
                const avgNet = groups.reduce((sum, g) => sum + g.netImpact * g.pop, 0);
                return { tax: -avgTax, net: avgNet };
            });

            return {
                labels: deciles,
                taxCost: decileData.map(d => d.tax),
                netImpact: decileData.map(d => d.net),
                isTerritoryView: false
            };
        }
    };

    // ===== CHART RENDERING =====
    const renderChart = (data) => {
        const canvas = document.getElementById('mainChart');
        if (!canvas) return;
        const ctx = canvas.getContext('2d');

        const dpr = window.devicePixelRatio || 1;
        const rect = canvas.getBoundingClientRect();
        canvas.width = rect.width * dpr;
        canvas.height = rect.height * dpr;
        ctx.scale(dpr, dpr);

        const width = rect.width;
        const height = rect.height;
        const padding = { top: 40, right: 30, bottom: 60, left: 60 };
        const chartWidth = width - padding.left - padding.right;
        const chartHeight = height - padding.top - padding.bottom;
        const isMobile = width < 500;

        // Mise à jour de la légende
        const tx = (key, fallback) => (typeof window.t === 'function') ? window.t(key) : fallback;
        const legendItem = document.getElementById('redistributionLegend');
        if (legendItem) {
            if (data.isTerritoryView) {
                legendItem.innerHTML = `
                    <div style="display: flex; flex-direction: column; gap: 4px; align-items: center;">
                        <span style="font-weight: 600; font-size: 0.85em;">${tx('legend_after_colon', 'Coût après redistribution :')}</span>
                        <div class="legend-territories">
                            <span class="legend-sub-item"><span class="legend-color" style="background: #10b981;"></span> ${tx('territory_rural', 'Rural')}</span>
                            <span class="legend-sub-item"><span class="legend-color" style="background: #f59e0b;"></span> ${tx('territory_banlieue', 'Banlieue')}</span>
                            <span class="legend-sub-item"><span class="legend-color" style="background: #3b82f6;"></span> ${tx('territory_centre', 'Centre')}</span>
                        </div>
                    </div>
                `;
            } else {
                legendItem.innerHTML = `
                    <span class="legend-color-split">
                        <span style="background: #34d399;"></span>
                        <span style="background: #f87171;"></span>
                    </span>
                    <span>${tx('legend_after', 'Coût après redistribution')}</span>
                `;
            }
        }

        ctx.clearRect(0, 0, width, height);

        // 1. Calcul de l'échelle dynamique
        const allValues = [...data.taxCost, ...data.netImpact];
        let maxVal = Math.max(...allValues);
        let minVal = Math.min(...allValues);

        // Garantir un minimum de visibilité et inclure 0
        maxVal = Math.max(maxVal, 200);
        minVal = Math.min(minVal, -500);

        // Déterminer un pas "propre" pour la grille (200, 500, ou 1000)
        const rawRange = maxVal - minVal;
        let step = 500;
        if (rawRange <= 2000) step = 200;
        if (rawRange > 5000) step = 1000;

        const maxValue = Math.ceil(maxVal / step) * step;
        const minValue = Math.floor(minVal / step) * step;
        const range = maxValue - minValue;

        const getY = (val) => padding.top + chartHeight - ((val - minValue) / range) * chartHeight;
        const zeroY = getY(0);

        // 2. Dessiner les axes et la grille
        ctx.beginPath();
        ctx.strokeStyle = '#e2e8f0';
        ctx.lineWidth = 1;
        for (let i = minValue; i <= maxValue; i += step) {
            const y = getY(i);
            ctx.moveTo(padding.left, y);
            ctx.lineTo(padding.left + chartWidth, y);
        }
        ctx.stroke();

        // Axe Zero
        ctx.beginPath();
        ctx.strokeStyle = '#64748b';
        ctx.lineWidth = 2;
        ctx.moveTo(padding.left, zeroY);
        ctx.lineTo(padding.left + chartWidth, zeroY);
        ctx.stroke();

        // 3. Dessiner les barres
        // ... (reste du code identique)

        const nBars = data.labels.length;
        const barWidth = (chartWidth / nBars) * 0.75;
        const gap = (chartWidth / nBars) * 0.25;

        data.labels.forEach((label, i) => {
            const x = padding.left + i * (barWidth + gap) + gap / 2;

            // Couleurs basées sur le territoire
            let barColor = '#34d399'; // default green
            if (data.isTerritoryView) {
                const territory = label.split(' ')[1];
                if (territory === 'R') barColor = '#10b981'; // Rural green
                if (territory === 'B') barColor = '#f59e0b'; // Banlieue orange
                if (territory === 'C') barColor = '#3b82f6'; // Centre blue
            } else {
                barColor = data.netImpact[i] >= 0 ? '#34d399' : '#f87171';
            }

            // A. Barre Coût Taxe (Pointillés/Hachuré)
            const taxY = getY(data.taxCost[i]);
            const taxH = Math.abs(taxY - zeroY);
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = data.isTerritoryView ? 'rgba(100, 116, 139, 0.4)' : 'rgba(59, 130, 246, 0.5)';
            ctx.strokeRect(x, zeroY, barWidth, taxH);
            ctx.fillStyle = data.isTerritoryView ? 'rgba(0,0,0,0.03)' : 'rgba(59, 130, 246, 0.05)';
            ctx.fillRect(x, zeroY, barWidth, taxH);
            ctx.setLineDash([]);

            // B. Barre Impact Net (Pleine)
            const netY = getY(data.netImpact[i]);
            const netH = Math.abs(netY - zeroY);
            ctx.fillStyle = barColor;
            ctx.fillRect(x, Math.min(zeroY, netY), barWidth, netH);

            // C. Labels X
            if (!data.isTerritoryView || (i % 3 === 1)) {
                ctx.fillStyle = '#64748b';
                ctx.font = '12px Inter, sans-serif';
                ctx.textAlign = 'center';
                const labelX = x + barWidth / 2;
                const displayText = data.isTerritoryView ? `D${Math.floor(i / 3) + 1}` : label;
                ctx.fillText(displayText, labelX, height - padding.bottom + 25);
            }
        });

        // 4. Légende Y
        ctx.fillStyle = '#64748b';
        ctx.font = '11px Inter, sans-serif';
        ctx.textAlign = 'right';
        for (let i = minValue; i <= maxValue; i += step) {
            ctx.fillText(i + ' €', padding.left - 10, getY(i) + 4);
        }

        ctx.font = isMobile ? 'bold 10px Inter, sans-serif' : 'bold 12px Inter, sans-serif';
        ctx.fillText(tx('chart_axis_decile', 'Déciles de niveau de vie'), padding.left + chartWidth / 2, height - 10);
    };

    const updateSubsidyTotal = () => {
        const totalSubsidyAmountEl = document.getElementById('totalSubsidyAmount');
        const gaugeFill = document.getElementById('subsidyGaugeFill');
        if (!totalSubsidyAmountEl) return;

        // Sélection des données d'émissions en fonction du scope
        const currentBaseEmissions = state.restrictedScope ? restrictedBaseEmissions : baseEmissions;

        // Calculer les émissions totales moyennes par ménage (moyenne des 10 déciles)
        const avgEmissionsPerHH = currentBaseEmissions.reduce((a, b) => a + b, 0) / 10;

        // Calculer le montant total collecté, TVA comprise, à l'échelle nationale (30 millions de ménages en France)
        const totalNationalCollected = avgEmissionsPerHH * priceWithVat(state.carbonPrice) * 30000000;

        // Calculer la part de subventions (100 - redistributionPercent)
        const subsidyPercent = 100 - state.redistributionPercent;

        // Calculer le montant des subventions en milliards d'euros
        const subsidyAmount = (totalNationalCollected * subsidyPercent / 100) / 1000000000; // Division par 10^9 pour convertir en milliards

        // Afficher le montant
        totalSubsidyAmountEl.textContent = `(${subsidyAmount.toFixed(1)} Md€)`;

        // Mettre à jour la jauge
        if (gaugeFill) {
            gaugeFill.style.width = `${subsidyPercent}%`;
        }
    };

    const updateAll = () => {
        const data = calculateData(state);
        renderChart(data);
        updateSubsidyTotal();

        // Handle subsidies panel visibility and state
        const panel = document.getElementById('subsidiesPanel');
        const grid = document.querySelector('.content-grid');
        const sliders = panel.querySelectorAll('.compact-slider');

        if (state.redistributionPercent < 100) {
            panel.style.display = 'block';
            panel.classList.remove('disabled');
            grid.classList.add('has-right-sidebar');
            // Activer tous les curseurs
            sliders.forEach(slider => slider.disabled = false);
        } else {
            // Garder visible mais griser
            panel.style.display = 'block';
            panel.classList.add('disabled');
            grid.classList.add('has-right-sidebar');
            // Désactiver tous les curseurs
            sliders.forEach(slider => slider.disabled = true);
        }

        // Modalité de versement : sans objet si aucun revenu direct
        const modalityControl = document.getElementById('modalityControl');
        if (modalityControl) {
            const noRevenue = state.redistributionPercent === 0;
            modalityControl.style.opacity = noRevenue ? '0.4' : '';
            modalityControl.querySelectorAll('input[type="radio"]').forEach(r => r.disabled = noRevenue);
        }
    };

    // ===== SLIDERS SETUP =====
    const setupSlider = (id, valueId, param) => {
        const slider = document.getElementById(id);
        const display = document.getElementById(valueId);

        if (!slider) return;

        const updateValue = () => {
            const val = parseInt(slider.value);
            state[param] = val;

            if (display) {
                if (param === 'redistributionPercent') {
                    display.textContent = `Revenu ${val}% / Sub. ${100 - val}%`;
                } else if (param === 'carbonPrice') {
                    display.innerHTML = `${val} <span class="unit">€/tCO2eq</span>`;
                } else {
                    display.textContent = val + '%';
                }
            }
            updateAll();
        };

        slider.addEventListener('input', updateValue);
        // Initial set logic
        if (display) {
            if (param === 'redistributionPercent') {
                display.textContent = `Revenu ${slider.value}% / Sub. ${100 - slider.value}%`;
            } else if (param === 'carbonPrice') {
                display.innerHTML = `${slider.value} <span class="unit">€/tCO2eq</span>`;
            } else {
                display.textContent = slider.value + '%';
            }
        }
    };


    // ===== SUBSIDIES MANAGEMENT =====
    const initSubsidiesUI = () => {
        console.log('[INIT] initSubsidiesUI called, state.subsidies:', state.subsidies);
        const container = document.getElementById('subsidiesList');
        if (!container) {
            console.error('[INIT] subsidiesList container not found!');
            return;
        }
        console.log('[INIT] container found, proceeding with UI generation');
        container.innerHTML = '';

        state.subsidies.forEach((sub, index) => {
            const displayName = getSubsidyDisplayName(index);
            const control = document.createElement('div');
            control.className = 'compact-slider-control';
            control.innerHTML = `
                <div class="compact-slider-name" data-subsidy-index="${index}" title="${displayName}">${displayName}</div>
                <div class="compact-slider-wrapper">
                    <input type="range" class="compact-slider" id="${sub.id}" min="0" max="100" value="${sub.percent}">
                    <span class="compact-slider-percentage" id="${sub.id}-percent">${sub.percent}%</span>
                </div>
            `;
            container.appendChild(control);

            const slider = control.querySelector('input');
            slider.addEventListener('input', (e) => {
                balanceSubsidies(index, parseInt(e.target.value));
            });
        });
    };

    const balanceSubsidies = (changedIndex, newValue) => {
        const changedSub = state.subsidies[changedIndex];
        const oldValue = changedSub.percent;

        // Clamper la nouvelle valeur entre 0 et 100
        newValue = Math.max(0, Math.min(100, newValue));

        // Si changement à 100%, mettre tous les autres à 0
        if (newValue === 100) {
            state.subsidies.forEach((sub, i) => {
                if (i === changedIndex) {
                    sub.percent = 100;
                } else {
                    sub.percent = 0;
                }
            });
            updateSubsidiesUI();
            return;
        }

        // Appliquer le nouveau pourcentage
        changedSub.percent = newValue;

        // Calculer le reste à distribuer
        const remaining = 100 - newValue;

        // Récupérer les autres sliders (excluant le slider modifié)
        const otherIndices = state.subsidies
            .map((_, i) => i)
            .filter(i => i !== changedIndex);

        // Calculer la somme actuelle des autres sliders
        const currentOthersSum = otherIndices.reduce((sum, i) => sum + state.subsidies[i].percent, 0);

        if (currentOthersSum === 0) {
            // Si tous les autres sont à 0, distribuer uniformément
            const perOther = remaining / otherIndices.length;
            otherIndices.forEach(i => {
                state.subsidies[i].percent = perOther;
            });
        } else {
            // Redistribuer proportionnellement au poids actuel
            otherIndices.forEach(i => {
                const ratio = state.subsidies[i].percent / currentOthersSum;
                state.subsidies[i].percent = remaining * ratio;
            });
        }

        // Arrondir tous les pourcentages
        state.subsidies.forEach(sub => {
            sub.percent = Math.round(sub.percent);
        });

        // Correction finale pour garantir exactement 100%
        let total = state.subsidies.reduce((a, b) => a + b.percent, 0);
        const diff = 100 - total;

        if (diff !== 0) {
            // Ajuster le slider qui a le plus de marge (pas celui qu'on vient de modifier)
            const adjustableIndex = otherIndices.reduce((maxIdx, i) => {
                return state.subsidies[i].percent > state.subsidies[maxIdx].percent ? i : maxIdx;
            }, otherIndices[0]);

            state.subsidies[adjustableIndex].percent = Math.max(0, state.subsidies[adjustableIndex].percent + diff);
        }

        updateSubsidiesUI();
    };

    const updateSubsidiesUI = () => {
        state.subsidies.forEach(sub => {
            const slider = document.getElementById(sub.id);
            const percentSpan = document.getElementById(`${sub.id}-percent`);
            if (slider) {
                slider.value = sub.percent;
            }
            if (percentSpan) {
                percentSpan.textContent = Math.round(sub.percent) + '%';
            }
        });
        updateAll();
    };


    // Initialize Carbon Price Slider with tooltip on thumb
    const carbonPriceSlider = document.getElementById('carbonPriceSlider');
    const carbonPriceTooltip = document.getElementById('carbonPriceTooltip');

    if (carbonPriceSlider && carbonPriceTooltip) {
        const updateCarbonPrice = () => {
            const val = parseInt(carbonPriceSlider.value);
            state.carbonPrice = val;

            // Update tooltip text
            carbonPriceTooltip.textContent = `${val} €/tCO2eq`;

            // Calculate position (percentage along the slider)
            const min = parseInt(carbonPriceSlider.min);
            const max = parseInt(carbonPriceSlider.max);
            const percent = ((val - min) / (max - min)) * 100;
            carbonPriceTooltip.style.left = `${percent}%`;

            updateAll();
        };

        carbonPriceSlider.addEventListener('input', updateCarbonPrice);
        // Initialize
        updateCarbonPrice();
    }

    // Slider de redistribution (met à jour les deux pourcentages)
    const redistributionSlider = document.getElementById('redistributionSlider');
    const subsidiesPercent = document.getElementById('subsidiesPercent');
    const revenuePercent = document.getElementById('revenuePercent');

    const refreshRedistributionLabels = () => {
        if (!redistributionSlider || !subsidiesPercent || !revenuePercent) return;
        const val = parseInt(redistributionSlider.value);
        const subPrefix = (typeof window.t === 'function') ? window.t('sub_prefix') : 'Sub.';
        const revPrefix = (typeof window.t === 'function') ? window.t('rev_prefix') : 'Revenu';
        subsidiesPercent.textContent = `${subPrefix} ${100 - val}%`;
        revenuePercent.textContent = `${revPrefix} ${val}%`;
    };

    if (redistributionSlider && subsidiesPercent && revenuePercent) {
        const updateRedistribution = () => {
            state.redistributionPercent = parseInt(redistributionSlider.value);
            refreshRedistributionLabels();
            updateAll();
        };

        redistributionSlider.addEventListener('input', updateRedistribution);
        // Initialisation
        refreshRedistributionLabels();
    }

    // Slider de pondération (sans affichage de valeur, utilise l'icône d'aide)
    const ponderationSlider = document.getElementById('ponderationSlider');
    if (ponderationSlider) {
        ponderationSlider.addEventListener('input', (e) => {
            state.ponderationPercent = parseInt(e.target.value);
            updateAll();
        });
    }

    setupSlider('bonusSlider', 'bonusValue', 'bonusPercent');

    // Add event listeners for bonus slider and territory view checkbox
    document.getElementById('bonusSlider').addEventListener('input', (e) => {
        state.bonusPercent = parseInt(e.target.value);
        updateAll();
    });

    document.getElementById('territoryViewCheckbox').addEventListener('change', (e) => {
        state.viewByTerritory = e.target.checked;
        updateAll();
    });

    document.getElementById('fullScopeRadio').addEventListener('change', (e) => {
        if (e.target.checked) {
            state.restrictedScope = false;
            updateAll();
        }
    });

    document.getElementById('restrictedScopeRadio').addEventListener('change', (e) => {
        if (e.target.checked) {
            state.restrictedScope = true;
            updateAll();
        }
    });

    document.querySelectorAll('input[name="modalityType"]').forEach(radio => {
        radio.addEventListener('change', (e) => {
            if (e.target.checked) {
                state.redistributionModality = e.target.value;
                updateAll();
            }
        });
    });

    // Initialize Subsidies UI
    console.log('[INIT] About to call initSubsidiesUI');
    initSubsidiesUI();
    console.log('[INIT] initSubsidiesUI completed');

    // Initial Render
    updateAll();

    // Le canvas ne redessine pas tout seul : sans ce second rendu, les libellés
    // restent dans la police de repli tant qu'une interaction n'a pas lieu.
    if (document.fonts && document.fonts.ready) {
        document.fonts.ready.then(updateAll);
    }

    window.addEventListener('resize', () => {
        updateAll();
    });

    // Lorsqu'on change de langue : rafraîchir les libellés des subventions,
    // les préfixes du curseur de redistribution, et redessiner le graphique
    // (légende + étiquette d'axe). Les éléments avec data-i18n sont gérés par i18n.js.
    document.addEventListener('langchange', () => {
        document.querySelectorAll('[data-subsidy-index]').forEach(el => {
            const idx = parseInt(el.getAttribute('data-subsidy-index'), 10);
            const displayName = getSubsidyDisplayName(idx);
            el.textContent = displayName;
            el.setAttribute('title', displayName);
        });
        refreshRedistributionLabels();
        updateAll();
    });

    // ===== VOTE FUNCTIONALITY =====
    const voteBtn = document.getElementById('voteBtn');
    const tt = (key, fallback) => (typeof window.t === 'function') ? window.t(key) : fallback;

    const setVoteButtonHTML = (mainKey, subKey, mainFallback, subFallback) => {
        if (!voteBtn) return;
        voteBtn.innerHTML =
            `<span class="vote-text-main" data-i18n="${mainKey}">${tt(mainKey, mainFallback)}</span>` +
            `<span class="vote-text-sub" data-i18n="${subKey}">${tt(subKey, subFallback)}</span>`;
    };

    const resetVoteButton = () => {
        setVoteButtonHTML('vote_main', 'vote_sub', 'Je vote', 'pour cette redistribution');
        voteBtn.style.background = '';
        voteBtn.disabled = false;
    };

    if (voteBtn) {
        voteBtn.addEventListener('click', async () => {
            // Désactiver le bouton pendant l'envoi
            voteBtn.disabled = true;
            voteBtn.textContent = tt('vote_sending', 'Envoi...');

            try {
                // Préparer les données de vote — on envoie les noms FR canoniques
                // pour que les données du Google Sheet restent stables quelle que
                // soit la langue choisie par l'utilisateur.
                const voteData = {
                    timestamp: new Date().toISOString(),
                    carbonPrice: state.carbonPrice,
                    redistributionPercent: state.redistributionPercent,
                    ponderationPercent: state.ponderationPercent,
                    bonusPercent: state.bonusPercent,
                    redistributionModality: state.redistributionPercent > 0 ? state.redistributionModality : '',
                };

                state.subsidies.forEach((sub, index) => {
                    voteData[`subsidy_${index}_name`] = subsidiesNames[index] || sub.name;
                    voteData[`subsidy_${index}_percent`] = Math.round(sub.percent);
                });

                // Construire l'URL avec les paramètres
                const params = new URLSearchParams(voteData);
                const url = `https://script.google.com/macros/s/AKfycbyNBdPzROMkhnNCCCWfkaOJVFwgBKsRwXe3dYIwOD36tVl77hDgSoT32mCYxJIkkpo_Iw/exec?${params.toString()}`;

                // Envoyer au Google Sheet via GET
                await fetch(url, { method: 'GET', mode: 'no-cors' });

                // Succès (no-cors ne permet pas de lire la réponse, mais si pas d'erreur = succès)
                setVoteButtonHTML('vote_success_main', 'vote_success_sub',
                    '✓ Vote enregistré !', 'Merci pour votre participation');
                voteBtn.style.background = '#4CAF50';

                setTimeout(resetVoteButton, 3000);

            } catch (error) {
                console.error('Erreur lors de l\'envoi du vote:', error);
                setVoteButtonHTML('vote_error_main', 'vote_error_sub', '⚠ Erreur', 'Réessayez');
                voteBtn.style.background = '#e74c3c';

                setTimeout(resetVoteButton, 3000);
            }
        });
    }

    // ===== EXPORT FUNCTIONALITY =====
    const exportBtn = document.getElementById('exportBtn');
    if (exportBtn) {
        exportBtn.addEventListener('click', () => {
            const data = calculateData(state);
            const header = data.isTerritoryView ?
                ["Décile", "Territoire", "Coût Taxe Carbone TTC (€)", "Impact Net TTC (€)"] :
                ["Décile", "Coût Taxe Carbone TTC (€)", "Impact Net TTC (€)"];

            const rows = [header];

            data.labels.forEach((label, i) => {
                if (data.isTerritoryView) {
                    const parts = label.split(' ');
                    const decile = parts[0];
                    const territoryMap = { 'R': 'Rural', 'B': 'Banlieue', 'C': 'Centre' };
                    const territory = territoryMap[parts[1]] || parts[1];
                    rows.push([decile, territory, data.taxCost[i], data.netImpact[i]]);
                } else {
                    rows.push([label, data.taxCost[i], data.netImpact[i]]);
                }
            });

            const worksheet = XLSX.utils.aoa_to_sheet(rows);
            const workbook = XLSX.utils.book_new();
            XLSX.utils.book_append_sheet(workbook, worksheet, "Données Simulation");

            const modalityLabels = { virement: 'Virement automatique', facture_electricite: "Remise sur facture d'électricité" };
            const paramsSheet = XLSX.utils.aoa_to_sheet([
                ["Paramètre", "Valeur"],
                ["Prix carbone hors TVA (€/tCO2eq)", state.carbonPrice],
                ["TVA appliquée (%)", Math.round(VAT_RATE * 100)],
                ["Périmètre", state.restrictedScope ? "Transport routier et logement" : "Toutes émissions"],
                ["Part revenu direct (%)", state.redistributionPercent],
                ["Modalité de versement", state.redistributionPercent > 0 ? modalityLabels[state.redistributionModality] : "Sans objet"],
                ["Bonus bas revenus (%)", state.ponderationPercent],
                ["Bonus zones rurales (%)", state.bonusPercent],
            ]);
            XLSX.utils.book_append_sheet(workbook, paramsSheet, "Paramètres");

            // Format filename with current date, time and view type
            const now = new Date();
            const dateStr = now.toISOString().split('T')[0];
            const timeStr = now.getHours().toString().padStart(2, '0') + 'h' + now.getMinutes().toString().padStart(2, '0');
            const viewType = data.isTerritoryView ? "territoire" : "decile";
            const filename = `ccl_france_${viewType}_${dateStr}_${timeStr}.xlsx`;

            // Use the built-in SheetJS writeFile method which is highly compatible
            XLSX.writeFile(workbook, filename);
        });
    }

    console.log('Simulation initialisée avec 12 subventions et logique de balance.');
});
