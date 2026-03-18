import BigNumber from 'bignumber.js';

/**
 * Calculates the estimated liquidation price of a perp position.
 *
 * Long:  oraclePrice − (maintHealth / amount / longWeightMaintenance)
 * Short: oraclePrice + (maintHealth / |amount| / shortWeightMaintenance)
 *
 * Returns null when the position is zero or liquidation price is unreasonable
 * (negative for longs, or >10× oracle for shorts).
 */
export function calcEstimatedLiquidationPrice(params: {
  maintHealth: BigNumber;
  amount: BigNumber;
  oraclePrice: BigNumber;
  longWeightMaintenance: BigNumber;
  shortWeightMaintenance: BigNumber;
}): BigNumber | null {
  const {
    maintHealth,
    amount,
    oraclePrice,
    longWeightMaintenance,
    shortWeightMaintenance,
  } = params;

  if (amount.isZero()) return null;

  if (amount.isPositive()) {
    const liqPrice = oraclePrice.minus(
      maintHealth.div(amount).div(longWeightMaintenance),
    );
    return liqPrice.lte(0) ? null : liqPrice;
  }

  const liqPrice = oraclePrice.plus(
    maintHealth.div(amount.abs()).div(shortWeightMaintenance),
  );
  return liqPrice.gte(oraclePrice.times(10)) ? null : liqPrice;
}

/**
 * Calculates unrealized PnL: positionAmount × price − netEntry
 */
export function calcPnl(
  positionAmount: BigNumber,
  price: BigNumber,
  netEntry: BigNumber,
): BigNumber {
  return positionAmount.times(price).minus(netEntry);
}

/**
 * Calculates PnL fraction: pnl / |denominator|, returning zero when
 * denominator is effectively zero.
 */
export function calcPnlFrac(pnl: BigNumber, denominator: BigNumber): BigNumber {
  if (denominator.abs().lte(0.01)) return new BigNumber(0);
  return pnl.div(denominator.abs());
}

/**
 * Computes the entry cost before leverage for a perp position.
 *
 * leverageAdjustment = 1 − longWeightInitial
 * entryCost = |netEntry| × leverageAdjustment
 */
export function calcPerpEntryCostBeforeLeverage(
  longWeightInitial: BigNumber,
  netEntryUnrealized: BigNumber,
): BigNumber {
  const leverageAdjustment = new BigNumber(1).minus(longWeightInitial);
  return netEntryUnrealized.abs().times(leverageAdjustment);
}
