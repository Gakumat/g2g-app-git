// server.js - Final Version (All Routes & Deduplicated Autocomplete)

// 1. Import all our tools
const express = require('express');
const Papa = require('papaparse');
const fs = require('fs');
const path = require('path');
const dijkstra = require('dijkstrajs');

const app = express();
const port = 3000;

// --- DATA LOADING & GRAPH BUILDING ---
console.log("--- Starting Server ---");

let allLocations = [];
let nodeNameMap = {};
let routeInfoMap = {};
let baseTravelGraph = {};

try {
    // Load the CSV data from your /data folder
    const nodesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Nodes.csv'), 'utf8');
    let routesCSV = fs.readFileSync(path.join(__dirname, 'data', 'Routes.csv'), 'utf8');
    const destinationsCSV = fs.readFileSync(path.join(__dirname, 'data', 'Destinations.csv'), 'utf8');

    const nodes = Papa.parse(nodesCSV, { header: true, skipEmptyLines: true }).data;
    const routes = Papa.parse(routesCSV, { header: true, skipEmptyLines: true }).data;
    const destinations = Papa.parse(destinationsCSV, { header: true, skipEmptyLines: true }).data;
    
    // ** NEW AUTOCOMPLETE LOGIC **
    // Use a Map to ensure each location ID is unique.
    const locationMap = new Map();
    nodes.forEach(node => {
        if (node.NodeID && node.NodeName) {
            const id = node.NodeID.trim();
            const name = node.NodeName.trim();
            if (!locationMap.has(id)) {
                locationMap.set(id, { id, name });
            }
            nodeNameMap[id] = name;
        }
    });
    destinations.forEach(dest => {
        if (dest.DestinationID && (dest.DesitnationName || dest.DestinationName)) {
            const id = dest.DestinationID.trim();
            const name = (dest.DesitnationName || dest.DestinationName).trim();
            if (!locationMap.has(id)) {
                locationMap.set(id, { id, name });
            }
            if (!nodeNameMap[id]) {
                nodeNameMap[id] = name;
            }
        }
    });
    allLocations = Array.from(locationMap.values());
    console.log(`Loaded ${allLocations.length} unique locations for autocomplete.`);

    // 3. Build the Travel Graph
    nodes.forEach(node => {
        if (node.NodeID) baseTravelGraph[node.NodeID.trim()] = {};
    });

    routes.forEach(route => {
        const start = (route.NodeID || route.StartNodeID)?.trim();
        const end = (route.DestinationID || route.EndNodeID)?.trim();
        const weight = parseInt(route.PassiveTime_Secs || 0) + parseInt(route.ActiveTime_Secs || 0);

        // Ensure both start and end nodes are recognized in our graph structure
        if (start && end && typeof baseTravelGraph[start] !== 'undefined' && typeof baseTravelGraph[end] !== 'undefined' && !isNaN(weight)) {
            baseTravelGraph[start][end] = weight;
            routeInfoMap[`${start}-${end}`] = route;
        } else {
            // Log issues with routes that cannot be added to the graph
            if (!start || !end) {
                console.warn(`Skipping route due to missing Start/End NodeID: ${JSON.stringify(route)}`);
            } else if (typeof baseTravelGraph[start] === 'undefined') {
                console.warn(`Skipping route: Start node '${start}' not found in Nodes.csv. Route: ${JSON.stringify(route)}`);
            } else if (typeof baseTravelGraph[end] === 'undefined') {
                console.warn(`Skipping route: Destination node '${end}' not found in Nodes.csv. Route: ${JSON.stringify(route)}`);
            } else if (isNaN(weight)) {
                console.warn(`Skipping route due to invalid time values: ${JSON.stringify(route)}`);
            }
        }
    });
    console.log("Travel graph built successfully.");

    // 4. Create API Endpoints
    app.get('/api/locations', (req, res) => {
        res.json(allLocations);
    });

    app.get('/api/route', (req, res) => {
        const { startNode, endNode } = req.query;
        let foundPaths = new Map();

        // Validate inputs before attempting pathfinding
        if (!nodeNameMap[startNode]) {
            return res.status(400).json({ error: `Start location '${startNode}' not recognized. Please select from the autocomplete suggestions.` });
        }
        if (!nodeNameMap[endNode]) {
            return res.status(400).json({ error: `End location '${endNode}' not recognized. Please select from the autocomplete suggestions.` });
        }

        try {
            // Attempt to find the primary path
            const primaryPath = dijkstra.find_path(baseTravelGraph, startNode, endNode);
            foundPaths.set(JSON.stringify(primaryPath), primaryPath);

            // If a primary path is found, attempt to find alternative paths
            if (primaryPath && primaryPath.length > 1) {
                for (let i = 0; i < primaryPath.length - 1; i++) {
                    let tempGraph = JSON.parse(JSON.stringify(baseTravelGraph)); // Deep copy the graph
                    const u = primaryPath[i];
                    const v = primaryPath[i+1];
                    
                    // Temporarily remove the edge (u, v) to force an alternative route
                    if (tempGraph[u] && tempGraph[u][v] !== undefined) {
                        delete tempGraph[u][v];
                    }

                    try {
                        const altPathIds = dijkstra.find_path(tempGraph, startNode, endNode);
                        foundPaths.set(JSON.stringify(altPathIds), altPathIds);
                    } catch(e) {
                        // It's common for alternative paths not to exist, so we can silently fail here.
                        // console.warn(`Failed to find alternative path after breaking ${u}-${v}:`, e.message);
                    }
                }
            }
        } catch(e) {
            // This catch block handles the primary pathfinding failure
            console.error(`CRITICAL: Primary pathfinding failed for ${startNode} (${nodeNameMap[startNode]}) to ${endNode} (${nodeNameMap[endNode]}):`, e.message);
            return res.status(404).json({ error: `No path could be found from ${nodeNameMap[startNode] || startNode} to ${nodeNameMap[endNode] || endNode}. Reason: ${e.message}. Please check your data files.` });
        }
        
        if (foundPaths.size === 0) {
            // This case should ideally be caught by the try/catch above if primary path fails
            return res.status(404).json({ error: `No path could be found from ${nodeNameMap[startNode] || startNode} to ${nodeNameMap[endNode] || endNode}. Please check your data files.` });
        }

        let allPaths = [];
        for (const pathIds of foundPaths.values()) {
            let totalTime = 0, totalCost = 0, totalActiveTime = 0, loadingScreens = 0;
            const methods = new Set();

            for (let j = 0; j < pathIds.length - 1; j++) {
                const u = pathIds[j];
                const v = pathIds[j+1];
                const routeInfo = routeInfoMap[`${u}-${v}`];
                if(routeInfo) {
                    const activeTime = parseInt(routeInfo.ActiveTime_Secs || 0);
                    const passiveTime = parseInt(routeInfo.PassiveTime_Secs || 0);
                    totalActiveTime += activeTime;
                    totalTime += activeTime + passiveTime;
                    totalCost += parseInt(routeInfo.GoldCost || 0);
                    const method = routeInfo.Method.trim();
                    methods.add(method);
                    if (['Static Portal', 'Boat', 'Zeppelin'].includes(method)) {
                        loadingScreens++;
                    }
                } else {
                    // This is a critical warning: an edge exists in the graph but no corresponding routeInfo.
                    // This implies a data inconsistency between graph construction and routeInfoMap population.
                    console.warn(`Missing routeInfo for graph edge: ${u}-${v}. This path might be incomplete.`);
                    // Depending on severity, you might want to skip this path or return an error.
                    // For now, we'll let it proceed, but the cost/time for this segment will be 0.
                }
            }
            const bestScore = totalTime + (loadingScreens * 30);
            allPaths.push({
                path: pathIds.map(id => nodeNameMap[id] || id),
                totalTime, totalCost, totalActiveTime, loadingScreens, bestScore,
                methods: Array.from(methods)
            });
        }
        
        allPaths.sort((a, b) => a.bestScore - b.bestScore);
        res.json({ routes: allPaths });
    });

} catch (error) {
    console.error("CRITICAL SERVER STARTUP ERROR:", error);
    process.exit(1); // Exit if initial data loading or graph building fails
}

// 5. Serve the Frontend
app.get('/', (req, res) => {
    res.sendFile(path.join(__dirname, 'g2g-full-app.html'));
});
app.use(express.static(path.join(__dirname)));

app.listen(port, () => {
    console.log(`Gadgetzan2Grimrail server listening at http://localhost:${port}`);
});
