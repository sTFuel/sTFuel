'use client';
import { useState, useRef, useMemo } from 'react';
import { useQuery } from '@apollo/client/react';
import { GET_HOURLY_SNAPSHOTS, GET_DAILY_SNAPSHOTS, GET_EDGE_NODES, GET_USERS } from '@/graphql/queries';
import StatsCard from '@/components/StatsCard';
import DataTable from '@/components/DataTable';
import { formatTFuelBigInt, formatNumber, formatAddress, parseTimestamp, calculateNetStaked } from '@/lib/formatters';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer } from 'recharts';
import { useAPR } from '@/hooks/useAPR';
import { useBlockchainData } from '@/hooks/useBlockchainData';

type TabType = 'general' | 'edgenodes' | 'users';

export default function Stats() {
  const [activeTab, setActiveTab] = useState<TabType>('general');
  const [selectedMetric, setSelectedMetric] = useState('stfuelRate');
  const [dateRange, setDateRange] = useState('7d');

  // Use the APR hook
  const { apr, loading: aprLoading, error: aprError } = useAPR();

  // Use blockchain data hook for real-time on-chain data
  const { data: blockchainData, loading: blockchainLoading, unavailable } = useBlockchainData();

  // Stable query variables to prevent unnecessary re-renders
  const edgeNodesVariablesRef = useRef({ first: 50 });
  const usersVariablesRef = useRef({ first: 100, minBalance: '1000000000000000000' });
  
  // Create stable variables for snapshots based on date range
  const snapshotVariables = useMemo(() => {
    const fromDate = getDateRangeStartWithBuffer(dateRange);
    // Use current UTC time for backend query
    const toDate = new Date().toISOString();
    
    // Calculate how many data points we need based on time range
    const timeDiffMs = new Date(toDate).getTime() - new Date(fromDate).getTime();
    const daysDiff = timeDiffMs / (1000 * 60 * 60 * 24);
    
    // Determine appropriate request size based on time range
    let first = 200;
    if (daysDiff <= 1) {
      first = 30; // 24 hours = 24 hours, request 30 to ensure we get all hourly data
    } else if (daysDiff <= 7) {
      first = 200; // 7 days = ~168 hours, request 200 to ensure we get all hourly data
    } else if (daysDiff <= 30) {
      first = 1000; // 30 days = ~720 hours, request 1000 to ensure we get all hourly data
    } else if (daysDiff <= 90) {
      first = 100; // 90 days, use daily snapshots - request 100 days
    } else {
      first = 400; // 1 year, use daily snapshots - request 400 days to cover full year
    }
    
    return {
      first,
      fromDate,
      toDate,
      useDaily: daysDiff > 30, // Use daily snapshots for 90+ day ranges
    };
  }, [dateRange]);

  // Use appropriate query based on time range
  const { data: hourlyData, loading: hourlyLoading } = useQuery(
    snapshotVariables.useDaily ? GET_DAILY_SNAPSHOTS : GET_HOURLY_SNAPSHOTS,
    {
      variables: {
        first: snapshotVariables.first,
        fromDate: snapshotVariables.fromDate,
        toDate: snapshotVariables.toDate,
      },
      fetchPolicy: 'network-only', // Always fetch fresh data when variables change
      notifyOnNetworkStatusChange: true,
      skip: false, // Always execute the query
    }
  );
  const { data: edgeNodesData, loading: edgeNodesLoading } = useQuery(GET_EDGE_NODES, {
    variables: edgeNodesVariablesRef.current,
    fetchPolicy: 'cache-first',
  });
  const { data: usersData, loading: usersLoading } = useQuery(GET_USERS, {
    variables: usersVariablesRef.current,
    fetchPolicy: 'cache-first'
  });

  // Get snapshots from the appropriate data source
  const snapshots = snapshotVariables.useDaily 
    ? (hourlyData as any)?.dailySnapshots?.edges?.map((edge: any) => edge.node) || []
    : (hourlyData as any)?.hourlySnapshots?.edges?.map((edge: any) => edge.node) || [];
  
  // Filter edge nodes: show if net staked > 0 OR (isLive and isActive)
  const edgeNodes = useMemo(() => {
    const allNodes = (edgeNodesData as any)?.edgeNodes?.edges?.map((edge: any) => edge.node) || [];
    return allNodes.filter((node: any) => {
      const netStaked = calculateNetStaked(node.totalStaked, node.totalUnstaked);
      const hasStaked = BigInt(netStaked) > BigInt(0);
      const isRunningAndActive = node.isLive === true && node.isActive === true;
      return hasStaked || isRunningAndActive;
    });
  }, [edgeNodesData]);
  const users = (usersData as any)?.users?.edges?.map((edge: any) => edge.node) || [];

  // Process chart data
  const chartData = useMemo(() => {
    if (!snapshots.length) return [];
    
    // Calculate time range to determine filtering strategy
    const timeDiffMs = new Date().getTime() - new Date(getDateRangeStart(dateRange)).getTime();
    const daysDiff = timeDiffMs / (1000 * 60 * 60 * 24);
    
    // Process all snapshots first
    const processedSnapshots = snapshots
      .map((snapshot: any) => {
        const stfuelRate = calculateExchangeRate(snapshot.tfuelBackingAmount, snapshot.stfuelTotalSupply);
        const timestamp = parseTimestamp(snapshot.snapshotTimestamp);
        const date = new Date(timestamp);
        
        // Create local date for display purposes
        const localDate = new Date(timestamp);
        
        return {
          timestamp,
          // Display date in user's local timezone
          date: localDate.toLocaleDateString('en-US', { 
            month: 'short', 
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
            timeZoneName: 'short'
          }),
          fullDate: date.toISOString(),
          localDate: localDate.toISOString(),
          timeValue: timestamp,
          stfuelRate: Number(stfuelRate.toFixed(6)),
          tfuelBacking: parseFloat(formatTFuelBigInt(snapshot.tfuelBackingAmount)),
          stakedTFuel: parseFloat(formatTFuelBigInt(snapshot.tfuelStakedAmount)),
          holdersCount: Number(snapshot.currentHoldersCount) || 0,
          referralRewards: parseFloat(formatTFuelBigInt(snapshot.totalReferralRewards)),
          edgeNodesCount: Number(snapshot.edgeNodesCount) || 0,
          hour: localDate.getHours(), // Use local time for deduplication logic
          day: localDate.toISOString().split('T')[0], // YYYY-MM-DD format in local time
          dayKey: localDate.toISOString().split('T')[0], // YYYY-MM-DD format in local time
          // Store raw values for APR calculation
          rawStfuelRate: stfuelRate,
          // Timezone information
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          utcOffset: localDate.getTimezoneOffset(),
        };
      })
      .sort((a: any, b: any) => a.timestamp - b.timestamp);

    // Calculate APR for each data point using the previous snapshot
    const snapshotsWithAPR = processedSnapshots.map((snapshot: any, index: number) => {
      if (index === 0) {
        return {
          ...snapshot,
          apr: 0, // Very first snapshot in the entire dataset has no previous data
        };
      }

      const previousSnapshot = processedSnapshots[index - 1];
      const timeDiffHours = (snapshot.timestamp - previousSnapshot.timestamp) / (1000 * 60 * 60);
      
      if (timeDiffHours <= 0 || previousSnapshot.rawStfuelRate === 0) {
        return {
          ...snapshot,
          apr: 0,
        };
      }

      // Calculate APR: ((current_rate / previous_rate) - 1) * (365 * 24 / hours_diff) * 100
      const rateChange = (snapshot.rawStfuelRate / previousSnapshot.rawStfuelRate) - 1;
      const annualizedRate = rateChange * (365 * 24 / timeDiffHours) * 100;
      
      return {
        ...snapshot,
        apr: Number(annualizedRate.toFixed(2)),
      };
    });
    
    // Apply filtering based on time range
    if (snapshotVariables.useDaily) {
      // For daily snapshots (90+ days), filter to only show the original time range
      const originalStart = new Date(getDateRangeStart(dateRange)).getTime();
      return snapshotsWithAPR.filter((snapshot: any) => snapshot.timestamp >= originalStart);
    } else if (daysDiff <= 1) {
      // For 24 hours, filter to only show the original 24h range and apply hourly deduplication
      const originalStart = new Date(getDateRangeStart(dateRange)).getTime();
      const filteredSnapshots = snapshotsWithAPR.filter((snapshot: any) => snapshot.timestamp >= originalStart);
      
      const hourlyData = new Map();
      filteredSnapshots.forEach((snapshot: any) => {
        const hourKey = `${snapshot.day}-${snapshot.hour}`;
        if (!hourlyData.has(hourKey)) {
          hourlyData.set(hourKey, snapshot);
        }
      });
      return Array.from(hourlyData.values());
    } else {
      // For hourly snapshots (7-30 days), filter to one snapshot per hour and original time range
      const originalStart = new Date(getDateRangeStart(dateRange)).getTime();
      const filteredSnapshots = snapshotsWithAPR.filter((snapshot: any) => snapshot.timestamp >= originalStart);
      
      const hourlyData = new Map();
      filteredSnapshots.forEach((snapshot: any) => {
        const hourKey = `${snapshot.day}-${snapshot.hour}`;
        if (!hourlyData.has(hourKey)) {
          hourlyData.set(hourKey, snapshot);
        }
      });
      return Array.from(hourlyData.values());
    }
  }, [snapshots, dateRange, snapshotVariables.useDaily]);

  const metricOptions = [
    { value: 'stfuelRate', label: 'Exchange Rate' },
    { value: 'tfuelBacking', label: 'TFuel Backing' },
    { value: 'stakedTFuel', label: 'Staked TFuel' },
    { value: 'holdersCount', label: 'Holders Count' },
    { value: 'referralRewards', label: 'Referral Rewards' },
    { value: 'edgeNodesCount', label: 'EdgeNodes Count' },
    { value: 'apr', label: 'Approx. APR' },
  ];

  const tabs = [
    { id: 'general', label: 'General' },
    { id: 'edgenodes', label: 'EdgeNodes' },
    { id: 'users', label: 'Users' },
  ];

  const chainValue = (value: string) => (unavailable ? '–' : value);
  const stakedPercentage =
    (parseFloat(blockchainData.totalStakedTFuel) / parseFloat(blockchainData.netAssetsBackingShares)) * 100 || 0;
  const holders = chartData[chartData.length - 1]?.holdersCount;

  return (
    <div className="flex flex-col gap-6 md:gap-8">
      <h1 className="text-2xl font-bold text-white md:text-3xl">Stats</h1>

      {/* Stats Overview */}
      <section>
        <div className="grid grid-cols-2 gap-3 md:gap-4 lg:grid-cols-4">
          <StatsCard
            label="sTFuel Supply"
            loading={blockchainLoading}
            value={chainValue(formatNumber(parseFloat(formatTFuelBigInt(blockchainData.totalSupply))))}
            color="theta"
          />
          <StatsCard
            label="TFuel Backing"
            loading={blockchainLoading}
            value={chainValue(formatNumber(parseFloat(formatTFuelBigInt(blockchainData.netAssetsBackingShares))))}
            color="tfuel"
          />
          <StatsCard
            label="TFuel Staked"
            loading={blockchainLoading}
            value={chainValue(formatNumber(parseFloat(formatTFuelBigInt(blockchainData.totalStakedTFuel))))}
            color="tfuel"
          />
          <StatsCard
            label="Staked Share"
            loading={blockchainLoading}
            value={chainValue(`${stakedPercentage.toFixed(1)}%`)}
            color="theta"
          />
          <StatsCard
            label="Approx. APR"
            loading={aprLoading}
            value={aprError ? '–' : `${formatNumber(apr)}%`}
            color="secondary"
          />
          <StatsCard
            label="TFuel per sTFuel"
            loading={blockchainLoading}
            value={chainValue(blockchainData.exchangeRate.toFixed(4))}
            color="theta"
          />
          <StatsCard
            label="Active EdgeNodes"
            loading={blockchainLoading}
            value={chainValue(formatNumber(blockchainData.usedNodes))}
            color="secondary"
          />
          <StatsCard
            label="Holders"
            loading={hourlyLoading && holders === undefined}
            value={holders === undefined ? '–' : formatNumber(holders)}
            color="theta"
          />
        </div>
        <p className="mt-3 text-xs text-text-secondary-dark md:text-sm">
          Live on-chain data. APR is based on historical data, and holders on the latest snapshot.
        </p>
      </section>

      {/* Tabs */}
      <div role="tablist" aria-label="Statistics" className="flex border-b border-border-dark/50 md:gap-4">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            onClick={() => setActiveTab(tab.id as TabType)}
            className={`-mb-px min-h-11 flex-1 cursor-pointer border-b-2 px-3 font-medium transition-colors md:flex-none ${
              activeTab === tab.id
                ? 'border-tfuel text-tfuel'
                : 'border-transparent text-text-secondary-dark hover:text-tfuel'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <section>
        {activeTab === 'general' && (
          <div className="space-y-4 md:space-y-6">
            {/* Chart Controls */}
            <div className="grid grid-cols-2 gap-3 sm:flex">
              <select
                aria-label="Metric"
                value={selectedMetric}
                onChange={(e) => setSelectedMetric(e.target.value)}
                className="field min-w-0 cursor-pointer sm:w-auto"
              >
                {metricOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
              <select
                aria-label="Time range"
                value={dateRange}
                onChange={(e) => setDateRange(e.target.value)}
                className="field min-w-0 cursor-pointer sm:w-auto"
              >
                <option value="24h">Last 24 hours</option>
                <option value="7d">Last 7 days</option>
                <option value="30d">Last 30 days</option>
                <option value="90d">Last 90 days</option>
                <option value="1y">Last year</option>
              </select>
            </div>

            {/* Chart */}
            <div className="bg-card-dark border border-border-dark/50 rounded-xl p-4 md:p-6">
              <h3 className="text-lg font-semibold text-white mb-4">
                {metricOptions.find(m => m.value === selectedMetric)?.label} Over Time
                <div className="text-sm font-normal text-text-secondary-dark mt-1">
                  Times displayed in {Intl.DateTimeFormat().resolvedOptions().timeZone} timezone
                </div>
              </h3>
              <div className="h-64 md:h-80">
                {hourlyLoading ? (
                  <div className="flex items-center justify-center h-full text-text-secondary-dark">
                    <div className="flex items-center gap-2">
                      <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-tfuel-color"></div>
                      Loading chart data...
                    </div>
                  </div>
                ) : chartData.length === 0 ? (
                  <div className="flex items-center justify-center h-full text-text-secondary-dark">
                    No data available for the selected time range
                  </div>
                ) : (
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={chartData} margin={{ top: 5, right: 10, left: 0, bottom: 5 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#325567" />
                      <XAxis 
                        dataKey="timeValue" 
                        type="number"
                        scale="time"
                        domain={getFixedDomain(dateRange)}
                        stroke="#A0A0B0"
                        fontSize={12}
                        tick={{ fill: '#A0A0B0' }}
                        ticks={generateFixedTicks(dateRange)}
                        tickFormatter={(value) => {
                          const date = new Date(value);
                          if (dateRange === '24h') {
                            return date.toLocaleTimeString('en-US', { hour: 'numeric', hour12: true });
                          }
                          if (dateRange === '1y') {
                            return date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' });
                          }
                          return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                        }}
                        interval="preserveStartEnd" // Drops labels that do not fit the screen
                        minTickGap={16}
                      />
                      <YAxis 
                        width={56}
                        stroke="#A0A0B0"
                        fontSize={12}
                        tick={{ fill: '#A0A0B0' }}
                        domain={['dataMin', 'dataMax']}
                        tickFormatter={(value) => {
                          if (selectedMetric === 'stfuelRate') {
                            return value.toFixed(5);
                          } else if (selectedMetric === 'apr') {
                            return `${value.toFixed(1)}%`;
                          } else if (selectedMetric === 'holdersCount' || selectedMetric === 'edgeNodesCount') {
                            return value.toLocaleString();
                          } else {
                            return formatNumber(value);
                          }
                        }}
                      />
                      <Tooltip 
                        contentStyle={{
                          backgroundColor: '#1A1A22',
                          border: '1px solid #325567',
                          borderRadius: '8px',
                          color: '#ffffff'
                        }}
                        labelFormatter={(label, payload) => {
                          if (payload && payload[0]) {
                            const data = payload[0].payload;
                            const localDate = new Date(data.timestamp);
                            return `${localDate.toLocaleString('en-US', {
                              year: 'numeric',
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit',
                              timeZoneName: 'short'
                            })}`;
                          }
                          return label;
                        }}
                        formatter={(value: any, name: any) => {
                          if (name === 'stfuelRate') {
                            return [Number(value).toFixed(6), 'Exchange Rate'];
                          } else if (name === 'apr') {
                            return [`${Number(value).toFixed(2)}%`, 'APR'];
                          } else if (name === 'holdersCount' || name === 'edgeNodesCount') {
                            return [Number(value).toLocaleString(), metricOptions.find(m => m.value === name)?.label];
                          } else {
                            return [formatNumber(Number(value)), metricOptions.find(m => m.value === name)?.label];
                          }
                        }}
                      />
                      <Line 
                        type="monotone" 
                        dataKey={selectedMetric} 
                        stroke="#ec8853" 
                        strokeWidth={2}
                        dot={chartData.length < 2}
                        activeDot={{ r: 5 }}
                        connectNulls={false}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                )}
              </div>
            </div>
          </div>
        )}

        {activeTab === 'edgenodes' && (
          <div className="overflow-hidden rounded-xl border border-border-dark/50 bg-card-dark">
            <h2 className="border-b border-border-dark/50 px-4 py-4 text-lg font-semibold text-white md:px-6">EdgeNodes</h2>
            <DataTable
              rows={edgeNodes}
              rowKey={(node: any) => node.id}
              loading={edgeNodesLoading}
              empty="No edge nodes found"
              columns={[
                { header: 'Address', cell: (node) => <span className="font-mono">{formatAddress(node.address.address)}</span> },
                {
                  header: 'Status',
                  cell: (node) => (
                    <span className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                      node.unstakeBlock
                        ? 'bg-yellow-500/20 text-yellow-400'
                        : node.isActive
                          ? 'bg-green-500/20 text-green-400'
                          : 'bg-red-500/20 text-red-400'
                    }`}>
                      {node.unstakeBlock ? 'Unstaking' : node.isActive ? 'Active' : 'Inactive'}
                    </span>
                  ),
                },
                { header: 'Total Staked', cell: (node) => formatTFuelBigInt(calculateNetStaked(node.totalStaked, node.totalUnstaked)) },
                { header: 'Node Type', cell: (node) => node.nodeType || 'N/A' },
                {
                  header: 'Is Live',
                  cell: (node) => (
                    <span className={`inline-flex rounded-full px-2 py-1 text-xs font-semibold ${
                      node.isLive ? 'bg-blue-500/20 text-blue-400' : 'bg-gray-500/20 text-gray-400'
                    }`}>
                      {node.isLive ? 'Live' : 'Offline'}
                    </span>
                  ),
                },
              ]}
            />
          </div>
        )}

        {activeTab === 'users' && (
          <div className="overflow-hidden rounded-xl border border-border-dark/50 bg-card-dark">
            <h2 className="border-b border-border-dark/50 px-4 py-4 text-lg font-semibold text-white md:px-6">Top Holders</h2>
            <DataTable
              rows={users}
              rowKey={(user: any) => user.id}
              loading={usersLoading}
              empty="No users found"
              columns={[
                { header: 'Address', cell: (user) => <span className="font-mono">{formatAddress(user.address.address)}</span> },
                { header: 'sTFuel Balance', cell: (user) => formatTFuelBigInt(user.stfuelBalance) },
                { header: 'Total Deposited', cell: (user) => formatTFuelBigInt(user.totalDeposited) },
                { header: 'Total Withdrawn', cell: (user) => formatTFuelBigInt(user.totalWithdrawn) },
              ]}
            />
          </div>
        )}
      </section>
    </div>
  );
}

// Helper functions
function getDateRangeStart(range: string): string {
    const now = new Date();
    switch (range) {
      case '24h':
        return new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
      case '7d':
        return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
      case '30d':
        return new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString();
      case '90d':
        return new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000).toISOString();
      case '1y':
        return new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString();
      default:
        return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
    }
  }

  function getDateRangeStartWithBuffer(range: string): string {
    const now = new Date();
    let startTime;
    switch (range) {
      case '24h':
        startTime = new Date(now.getTime() - 24 * 60 * 60 * 1000 - 10 * 60 * 60 * 1000);
        break;
      case '7d':
        startTime = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000 - 10 * 60 * 60 * 1000);
        break;
      case '30d':
        startTime = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000 - 10 * 60 * 60 * 1000);
        break;
      case '90d':
        startTime = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000 - 10 * 60 * 60 * 1000);
        break;
      case '1y':
        startTime = new Date(now.getTime() - 365 * 24 * 60 * 60 * 1000 - 10 * 60 * 60 * 1000);
        break;
      default:
        startTime = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000 - 10 * 60 * 60 * 1000);
    }
    // Return UTC time for backend query
    return startTime.toISOString();
  }

function getFixedDomain(dateRange: string): [number, number] {
  const now = new Date();
  const endTime = now.getTime();
  
  switch (dateRange) {
    case '24h':
      return [endTime - 24 * 60 * 60 * 1000, endTime];
    case '7d':
      return [endTime - 7 * 24 * 60 * 60 * 1000, endTime];
    case '30d':
      return [endTime - 30 * 24 * 60 * 60 * 1000, endTime];
    case '90d':
      return [endTime - 90 * 24 * 60 * 60 * 1000, endTime];
    case '1y':
      return [endTime - 365 * 24 * 60 * 60 * 1000, endTime];
    default:
      return [endTime - 7 * 24 * 60 * 60 * 1000, endTime];
  }
}

function generateFixedTicks(dateRange: string): number[] {
  const now = new Date();
  const ticks: number[] = [];
  
  switch (dateRange) {
    case '24h':
      // Every 4 hours for 24 hours
      for (let i = 24; i >= 0; i -= 4) {
        const date = new Date(now.getTime() - i * 60 * 60 * 1000);
        ticks.push(date.getTime());
      }
      break;
      
    case '7d':
      // Every day at 12pm for 7 days
      for (let i = 6; i >= 0; i--) {
        const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        date.setHours(12, 0, 0, 0); // Set to 12pm
        ticks.push(date.getTime());
      }
      break;
      
    case '30d':
      // Every 2 days at 12pm for 30 days
      for (let i = 30; i >= 0; i -= 2) {
        const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        date.setHours(12, 0, 0, 0); // Set to 12pm
        ticks.push(date.getTime());
      }
      break;
      
    case '90d':
      // Every 6 days at 12pm for 90 days
      for (let i = 90; i >= 0; i -= 6) {
        const date = new Date(now.getTime() - i * 24 * 60 * 60 * 1000);
        date.setHours(12, 0, 0, 0); // Set to 12pm
        ticks.push(date.getTime());
      }
      break;
      
    case '1y':
      // Every month at 12pm for 1 year
      for (let i = 12; i >= 0; i--) {
        const date = new Date(now.getFullYear(), now.getMonth() - i, 1, 12, 0, 0, 0);
        ticks.push(date.getTime());
      }
      break;
  }
  
  return ticks.sort((a, b) => a - b);
}


function calculateExchangeRate(tfuelBacking: string, stfuelSupply: string): number {
  try {
    const backing = parseFloat(tfuelBacking);
    const supply = parseFloat(stfuelSupply);
    return supply === 0 ? 0.1 : backing / supply;
  } catch {
    return 0.1;
  }
}
