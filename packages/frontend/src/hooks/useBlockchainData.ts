import { useState, useEffect } from 'react';
import { getBlockchainData, calculateExchangeRateFromBlockchain } from '@/lib/blockchainProvider';

interface BlockchainData {
  totalSupply: string;
  totalStakedTFuel: string;
  netAssetsBackingShares: string;
  usedNodes: number;
  exchangeRate: number;
}

export const useBlockchainData = () => {
  const [data, setData] = useState<BlockchainData>({
    totalSupply: '0',
    totalStakedTFuel: '0',
    netAssetsBackingShares: '0',
    usedNodes: 0,
    exchangeRate: 0.1,
  });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const fetchData = async () => {
      try {
        setError(null);
        const blockchainData = await getBlockchainData();
        
        const exchangeRate = calculateExchangeRateFromBlockchain(
          blockchainData.netAssetsBackingShares,
          blockchainData.totalSupply
        );

        setData({
          ...blockchainData,
          exchangeRate,
        });
      } catch (err: any) {
        console.error('useBlockchainData: Error fetching blockchain data:', err);
        setError(err.message || 'Failed to fetch blockchain data');
      } finally {
        setLoading(false);
      }
    };

    fetchData();

    // Refresh every minute, keeping the last values on screen meanwhile
    const interval = setInterval(fetchData, 60000);
    return () => clearInterval(interval);
  }, []);

  // True when nothing could be loaded yet, so that pages do not present zeros as real values
  const unavailable = Boolean(error) && data.totalSupply === '0';

  return { data, loading, error, unavailable };
};
